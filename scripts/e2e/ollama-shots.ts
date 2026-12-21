/**
 * Screenshots of Ollama Cloud's two connections on /settings, and of Maestro's new-edit form on a plan provider, from the
 * real built app in headless Chromium:
 *   bun run scripts/e2e/ollama-shots.ts <outDir>
 *
 * No real key and no call to ollama.com: the server runs in this process, and every request for https://ollama.com goes to a
 * fake that serves a model list shaped like the real /api/tags. Needs `bun run build`, playwright-core and a Chromium (CHROME_PATH).
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakePi } from "../../packages/editor/test/fake-llm.ts";
import { createStudioServer } from "../../src/tools/studio/ui.ts";

const out = process.argv[2];
if (!out) throw new Error("usage: ollama-shots.ts <outDir>");
mkdirSync(out, { recursive: true });

const require = createRequire(import.meta.url);
const roots = ["/usr/lib/node_modules/@playwright/cli/node_modules", "/usr/local/lib/node_modules"];
let chromium: { launch(o: object): Promise<any> } | undefined;
for (const root of roots) for (const pkg of ["playwright-core", "playwright"]) if (!chromium) try { chromium = require(join(root, pkg)).chromium; } catch { /* next */ }
if (!chromium) throw new Error("playwright-core not found");

const work = mkdtempSync(join(tmpdir(), "ollama-shots-"));
const CLOUD = [
  ["gpt-oss:120b", ["completion", "tools", "thinking"]],
  ["gpt-oss:20b", ["completion", "tools", "thinking"]],
  ["kimi-k3.1-pro", ["vision", "thinking", "completion", "tools"]],
  ["gemma4:31b", ["completion", "thinking", "tools", "vision"]],
  ["glm-5.3", ["completion", "thinking", "tools"]],
  ["clef:27b", ["decision", "vision"]],
] as const;
const LOCAL_APP = ["gpt-oss:120b-cloud", "gpt-oss:20b-cloud", "kimi-k3.1-pro:cloud"];
const fake = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/api/tags") return Response.json({ models: CLOUD.map(([name, capabilities]) => ({ name, capabilities, size: 0 })) });
    if (path === "/api/show") return Response.json({ capabilities: ["completion", "tools"] });
    return new Response("nope", { status: 404 });
  },
});
const fakeApp = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (new URL(req.url).pathname === "/api/tags" ? Response.json({ models: LOCAL_APP.map((name) => ({ name, size: 0 })) }) : Response.json({ capabilities: ["completion", "tools", "vision"] })) });
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  return url.origin === "https://ollama.com" ? realFetch(`http://127.0.0.1:${fake.port}${url.pathname}${url.search}`, init) : realFetch(input, init);
}) as typeof fetch;

// `pi` is asked whether it is ready on every Settings load: a fake one first on PATH, so the real one is never run.
process.env.PATH = `${fakePi().bin}:${process.env.PATH}`;
const everyone = (provider: string) => ({ agents: Object.fromEntries(["storyEditor", "cutter", "captioner", "critic"].map((r) => [r, { provider, model: null }])) });

const server = createStudioServer({ port: 0, projectsDir: join(work, "projects"), watch: false, dbPath: ":memory:", libraryDir: join(work, "library"), editsDir: join(work, "edits"), settingsFile: join(work, "settings.json") });
const put = (body: unknown) => fetch(`${server.url}/api/settings/llm`, { method: "PUT", headers: { "content-type": "application/json", origin: server.url }, body: JSON.stringify(body) });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/chromium", headless: true, args: ["--no-sandbox", "--force-color-profile=srgb", "--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors: string[] = [];
page.on("pageerror", (e: Error) => errors.push(String(e)));
page.on("console", (m: { type(): string; text(): string }) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
const idle = () => page.waitForFunction(() => !/Loading the model list|Looking for models/.test(document.body.innerText), null, { timeout: 20_000 });
const shot = async (name: string) => {
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
  console.log("shot", name);
};

try {
  // 1. Ollama Cloud, direct (the default): fixed address, key field, ollama.com's list with vision marked.
  await put({ ...everyone("ollama"), ollama_connection: "direct" });
  await page.goto(`${server.url}/settings`, { waitUntil: "load" });
  await page.waitForSelector("#llm-address", { timeout: 20_000 });
  await idle();
  await shot("10-ollama-direct-no-key");
  // 2. A key typed and saved: it is then "saved" and never shown again; one tiny test goes to the fake ollama.com.
  await page.fill("#llm-key-ollama", "ollama-demo-key-0123456789");
  await page.click("text=Save changes");
  await page.waitForSelector("text=A key is saved on this computer", { timeout: 10_000 });
  const leaked = await page.evaluate(() => document.documentElement.outerHTML.includes("ollama-demo-key") || [...document.querySelectorAll("input")].some((i) => i.value.includes("ollama-demo-key")));
  if (leaked) throw new Error("the saved Ollama key is in the page");
  await page.click("text=Test connections");
  await page.waitForSelector(".llm-result", { timeout: 20_000 });
  await shot("11-ollama-direct-key-saved-tested");
  // 3. Through Ollama on this computer: the address field and the sign-in note, no key.
  await put({ ollama_host: `127.0.0.1:${fakeApp.port}/v1`, ollama_connection: "local-app" });
  await page.goto(`${server.url}/settings`, { waitUntil: "load" });
  // A host saved with no connection chosen means the app on that host, as it did before the direct route existed.
  await page.waitForSelector("#llm-host-ollama", { timeout: 20_000 });
  await idle();
  const host = await page.inputValue("#llm-host-ollama");
  if (host !== `http://127.0.0.1:${fakeApp.port}`) throw new Error(`the address was not normalized: ${host}`);
  await shot("12-ollama-local-app");
  // 4. Maestro's new-edit form with a plan provider selected: no dollar approval; then with Claude: the $2 approval.
  await put({ ...everyone("ollama"), ollama_connection: "direct" });
  await page.goto(`${server.url}/maestro`, { waitUntil: "load" });
  await page.waitForSelector("form[aria-label='New edit']", { timeout: 20_000 });
  await page.uncheck("form[aria-label='New edit'] input[type=checkbox]");
  await page.waitForSelector("text=No per-call charge", { timeout: 10_000 });
  await shot("13-maestro-new-edit-plan");
  await put({ ...everyone("anthropic") });
  await page.goto(`${server.url}/maestro`, { waitUntil: "load" });
  await page.waitForSelector("form[aria-label='New edit']", { timeout: 20_000 });
  await page.uncheck("form[aria-label='New edit'] input[type=checkbox]");
  await page.waitForSelector("text=you approve up to $2.00", { timeout: 10_000 });
  await shot("14-maestro-new-edit-claude");
} catch (e) {
  // Say what the page showed, so a selector that never appears is not a mystery.
  console.error(String(e).slice(0, 300), "\nbrowser errors:", errors, "\npage text:", (await page.evaluate(() => document.body.innerText)).slice(0, 800));
  process.exitCode = 1;
} finally {
  await browser.close();
  await server.stop();
  fake.stop(true);
  fakeApp.stop(true);
  rmSync(work, { recursive: true, force: true });
}
if (errors.length) {
  console.error(`browser errors:\n${errors.join("\n")}`);
  process.exit(1);
}
console.log("no browser errors");
