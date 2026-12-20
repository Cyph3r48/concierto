/**
 * Screenshots of /settings in each provider state, from the real built app in headless Chromium:
 *   bun run scripts/e2e/settings-shots.ts <outDir>
 *
 * The Studio server runs in this process with a throwaway settings file. The Ollama states use a fake Ollama
 * (nothing is downloaded) except the two that ask the real one at 127.0.0.1:11434 what it lists: "ollama-cloud-real"
 * and "local-none-real". Needs `bun run build`, playwright-core and a Chromium (CHROME_PATH).
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStudioServer } from "../../src/tools/studio/ui.ts";

const out = process.argv[2];
if (!out) throw new Error("usage: settings-shots.ts <outDir>");
mkdirSync(out, { recursive: true });

const require = createRequire(import.meta.url);
const roots = ["/usr/lib/node_modules/@playwright/cli/node_modules", "/usr/local/lib/node_modules"];
let chromium: { launch(o: object): Promise<any> } | undefined;
for (const root of roots) for (const pkg of ["playwright-core", "playwright"]) if (!chromium) try { chromium = require(join(root, pkg)).chromium; } catch { /* next */ }
if (!chromium) throw new Error("playwright-core not found");

const work = mkdtempSync(join(tmpdir(), "settings-shots-"));
const fakeModels = (names: string[]) => names.map((name) => ({ name, size: name.includes("cloud") ? 0 : 3_300_000_000 }));
const state = { installed: ["gpt-oss:20b-cloud", "kimi-k3.1-pro:cloud"], pullDelayMs: 400 };
const fakeOllama = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/api/tags") return Response.json({ models: fakeModels(state.installed) });
    if (path === "/api/show") {
      const model = ((await req.json()) as { model: string }).model;
      return Response.json({ capabilities: model.startsWith("qwen3-vl") || model.startsWith("kimi") ? ["completion", "vision", "tools"] : ["completion", "tools"] });
    }
    if (path === "/api/pull") {
      return new Response(new ReadableStream({
        async start(c) {
          const send = (o: object) => c.enqueue(new TextEncoder().encode(`${JSON.stringify(o)}\n`));
          send({ status: "pulling manifest" });
          for (let i = 1; i <= 10; i++) {
            send({ status: "pulling 6a0746a1ec1a", digest: "sha256:a", total: 3_300_000_000, completed: i * 330_000_000 });
            await new Promise((r) => setTimeout(r, state.pullDelayMs));
          }
          send({ status: "success" });
          c.close();
        },
      }));
    }
    if (path === "/v1/chat/completions") return Response.json({ choices: [{ message: { content: null, tool_calls: [{ function: { name: "submit", arguments: '{"ok":true}' } }] } }] });
    return new Response("nope", { status: 404 });
  },
});
const fakeHost = `127.0.0.1:${fakeOllama.port}`;

const server = createStudioServer({ port: 0, projectsDir: join(work, "projects"), watch: false, dbPath: ":memory:", libraryDir: join(work, "library"), editsDir: join(work, "edits"), settingsFile: join(work, "settings.json") });
const put = (body: unknown) => fetch(`${server.url}/api/settings/llm`, { method: "PUT", headers: { "content-type": "application/json", origin: server.url }, body: JSON.stringify(body) });

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/chromium", headless: true, args: ["--no-sandbox", "--force-color-profile=srgb", "--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors: string[] = [];
page.on("pageerror", (e: Error) => errors.push(String(e)));
page.on("console", (m: { type(): string; text(): string }) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));

async function open(name: string, settle = ".llm-roles") {
  await page.goto(`${server.url}/settings`, { waitUntil: "load" });
  await page.waitForSelector(settle, { timeout: 20_000 });
  await page.waitForFunction(() => !/Loading the model list|Looking for models/.test(document.body.innerText), null, { timeout: 20_000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
  console.log("shot", name);
}

try {
  // 1. A fresh install: Claude, no key.
  await open("01-claude-no-key");
  // 2. A key typed in the page and saved: the page then says "saved" and never shows it.
  await page.fill("#llm-key-anthropic", "sk-ant-demo-0123456789abcdef");
  await page.click("text=Save changes");
  await page.waitForSelector("text=Key saved", { timeout: 10_000 });
  const leaked = await page.evaluate(() => document.documentElement.outerHTML.includes("sk-ant-demo") || [...document.querySelectorAll("input")].some((i) => i.value.includes("sk-ant")));
  if (leaked) throw new Error("the saved key is in the page");
  await page.screenshot({ path: join(out, "02-claude-key-saved.png"), fullPage: true });
  console.log("shot 02-claude-key-saved");
  // 3. OpenAI.
  await put({ provider: "openai", anthropic_key: null });
  await open("03-openai-no-key");
  // 4. Ollama Cloud through the Ollama app on this computer, asking the real local Ollama.
  await put({ provider: "ollama", ollama_connection: "local-app" });
  await open("04-ollama-cloud-real");
  // 5. Local model, nothing installed (the real Ollama here lists cloud models only): the recommendation.
  await put({ provider: "ollama-local" });
  await open("05-local-none-real", ".llm-recommend");
  // 6. Local model, fake Ollama with nothing local: click Download and catch it half way.
  await put({ ollama_host: fakeHost });
  await page.goto(`${server.url}/settings`, { waitUntil: "load" });
  await page.waitForSelector(".llm-recommend", { timeout: 20_000 });
  await page.click("text=Download 3.3 GB");
  await page.waitForFunction(() => Number(document.querySelector(".llm-pull [role=progressbar]")?.getAttribute("aria-valuenow")) >= 30, null, { timeout: 20_000 });
  await page.screenshot({ path: join(out, "06-local-downloading.png"), fullPage: true });
  console.log("shot 06-local-downloading");
  // 7. Finished: the page lists the model on its own when the job ends (no Refresh), and it sees images.
  state.installed = ["qwen3-vl:4b", "llama3.2:1b", "gpt-oss:20b-cloud"];
  await page.waitForSelector(".llm-installed li", { timeout: 30_000 });
  await page.waitForSelector(".llm-pull", { state: "detached", timeout: 30_000 });
  await page.check(".llm-test input[type=checkbox]");
  await page.click("text=Test connection");
  await page.waitForSelector(".llm-result", { timeout: 20_000 });
  await page.screenshot({ path: join(out, "07-local-installed-tested.png"), fullPage: true });
  console.log("shot 07-local-installed-tested");
  // 8. Local model whose Critic is a text-only model: the warning.
  await put({ models: { "ollama-local": { critic: "llama3.2:1b" } } });
  await open("08-local-critic-cannot-see", ".llm-installed li");
  // 9. Pi, asking the real `pi --list-models`.
  await put({ provider: "pi" });
  await open("09-pi-real");
} finally {
  await browser.close();
  await server.stop();
  fakeOllama.stop(true);
  rmSync(work, { recursive: true, force: true });
}
if (errors.length) {
  console.error(`browser errors:\n${errors.join("\n")}`);
  process.exit(1);
}
console.log("no browser errors");
