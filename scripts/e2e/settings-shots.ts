/**
 * Screenshots of /settings (connections, then a provider and model per agent) and of /maestro, from the real built app in
 * headless Chromium:
 *   bun run scripts/e2e/settings-shots.ts <outDir>
 *
 * The Studio server runs in this process with a throwaway settings file. Everything it talks to is a fake: an Ollama app
 * (nothing is downloaded), ollama.com (every request for that origin goes to a fake), and a `pi` first on PATH, so no real key,
 * login or model is touched. Needs `bun run build`, playwright-core and a Chromium (CHROME_PATH).
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakePi, OLLAMA_COM, routeOriginsTo } from "../../packages/editor/test/fake-llm.ts";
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
// ollama.com, as the direct route sees it: bare model names, with what each can do.
const CLOUD = [["gpt-oss:120b", ["completion", "tools", "thinking"]], ["gpt-oss:20b", ["completion", "tools", "thinking"]], ["kimi-k3.1-pro", ["vision", "completion", "tools"]], ["glm-5.3", ["completion", "tools", "thinking"]]] as const;
const fakeCloud = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (new URL(req.url).pathname === "/api/tags" ? Response.json({ models: CLOUD.map(([name, capabilities]) => ({ name, capabilities, size: 0 })) }) : Response.json({ choices: [{ message: { content: null, tool_calls: [{ function: { name: "submit", arguments: '{"ok":true}' } }] } }] })) });
const net = routeOriginsTo({ [OLLAMA_COM]: { url: `http://127.0.0.1:${fakeCloud.port}` } });
// A signed-in `pi` with the ChatGPT plan's models, first on PATH. The real one is never run.
const pi = fakePi();
await Bun.write(join(pi.bin, "models.txt"), `provider      model          context  max-out  thinking  images
openai-codex  gpt-6-luna     272K     128K     yes       yes
openai-codex  gpt-6.1-terra  500K     128K     yes       yes
openai-codex  gpt-6.2-sol    500K     128K     yes       yes
kimi-coding   k3             256K     32K      yes       no
`);
process.env.PATH = `${pi.bin}:${process.env.PATH}`;
const everyone = (provider: string, models: Record<string, string> = {}) => ({ agents: Object.fromEntries(["storyEditor", "cutter", "captioner", "critic"].map((r) => [r, { provider, model: models[r] ?? null }])) });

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
  await put({ ollama_host: fakeHost, ollama_connection: "local-app" });
  // 1. A fresh install: Claude for every agent, no key; the other providers listed with what each needs.
  await open("01-claude-no-key");
  // 2. A key typed in the page and saved: the page then says "saved" and never shows it.
  await page.fill("#llm-key-anthropic", "sk-ant-demo-0123456789abcdef");
  await page.click("text=Save changes");
  await page.waitForSelector("text=A key is saved on this computer", { timeout: 10_000 });
  const leaked = await page.evaluate(() => document.documentElement.outerHTML.includes("sk-ant-demo") || [...document.querySelectorAll("input")].some((i) => i.value.includes("sk-ant")));
  if (leaked) throw new Error("the saved key is in the page");
  await page.screenshot({ path: join(out, "02-claude-key-saved.png"), fullPage: true });
  console.log("shot 02-claude-key-saved");
  // 3. OpenAI for every agent, no key yet.
  await put({ ...everyone("openai"), anthropic_key: null });
  await open("03-openai-no-key");
  // 4. Ollama Cloud through the Ollama app on this computer.
  await put({ ...everyone("ollama"), ollama_connection: "local-app" });
  await open("04-ollama-cloud-app");
  // 5. Local model, nothing installed: the recommendation.
  state.installed = ["gpt-oss:20b-cloud", "kimi-k3.1-pro:cloud"];
  await put(everyone("ollama-local"));
  await open("05-local-none", ".llm-recommend");
  // 6. Local model: click Download and catch it half way.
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
  await put(everyone("ollama-local", { storyEditor: "qwen3-vl:4b", cutter: "qwen3-vl:4b", captioner: "qwen3-vl:4b", critic: "qwen3-vl:4b" }));
  await page.goto(`${server.url}/settings`, { waitUntil: "load" });
  await page.waitForSelector(".llm-installed li", { timeout: 30_000 });
  await page.check(".llm-test input[type=checkbox]");
  await page.click("text=Test connections");
  await page.waitForSelector(".llm-result", { timeout: 20_000 });
  await page.screenshot({ path: join(out, "07-local-installed-tested.png"), fullPage: true });
  console.log("shot 07-local-installed-tested");
  // 8. Local model whose Critic is a text-only model: the warning.
  await put({ agents: { critic: { provider: "ollama-local", model: "llama3.2:1b" } } });
  await open("08-local-critic-cannot-see", ".llm-installed li");
  // 9. Pi, with the fake `pi --list-models`.
  await put(everyone("pi"));
  await open("09-pi");
  // 10. A mix: each agent on a different company. Story Editor on the ChatGPT plan, Cutter on Ollama Cloud direct, Captioner on a
  // local model, Critic on Claude. Keys saved (fake), Ollama Cloud reached direct, ollama.com and `pi` are the fakes above.
  await put({ anthropic_key: "sk-ant-demo-0123456789abcdef", ollama_key: "ollama-demo-key-0123456789", ollama_connection: "direct", ollama_host: fakeHost });
  await put({ agents: { storyEditor: { provider: "chatgpt", model: "gpt-6.2-sol" }, cutter: { provider: "ollama", model: "gpt-oss:120b" }, captioner: { provider: "ollama-local", model: "qwen3-vl:4b" }, critic: { provider: "anthropic", model: "claude-opus-5-5" } } });
  await open("10-mixed-agents");
  // 11. The Critic's list open: one list, every provider's models, grouped; a provider that is not ready is greyed out.
  await put({ anthropic_key: null });
  await page.goto(`${server.url}/settings`, { waitUntil: "load" });
  await page.waitForSelector(".llm-roles", { timeout: 20_000 });
  await page.waitForFunction(() => !/Loading the model list|Looking for models/.test(document.body.innerText), null, { timeout: 20_000 });
  await page.evaluate(() => {
    const sel = document.querySelector<HTMLSelectElement>("#llm-role-critic")!;
    sel.size = sel.options.length + sel.querySelectorAll("optgroup").length;
    sel.style.height = "auto";
    sel.scrollIntoView();
  });
  await page.waitForTimeout(300);
  await page.locator(".llm-role").nth(3).screenshot({ path: join(out, "11-critic-options.png") });
  console.log("shot 11-critic-options");
  // 12. One provider for every agent, in one click (unsaved until Save changes).
  await put({ anthropic_key: "sk-ant-demo-0123456789abcdef" });
  await open("12-before-one-provider");
  await page.selectOption("#llm-all", "chatgpt");
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(out, "12-one-provider-chosen.png"), fullPage: true });
  console.log("shot 12-one-provider-chosen");
  // 13. Maestro's page, with the mix: each agent's provider and model, and what the edit costs.
  await put({ agents: { storyEditor: { provider: "chatgpt", model: "gpt-6.2-sol" }, cutter: { provider: "ollama", model: "gpt-oss:120b" }, captioner: { provider: "ollama-local", model: "qwen3-vl:4b" }, critic: { provider: "anthropic", model: "claude-opus-5-5" } } });
  await page.goto(`${server.url}/maestro`, { waitUntil: "load" });
  await page.waitForSelector(".maestro-agents li", { timeout: 20_000 });
  await page.uncheck("form[aria-label='New edit'] input[type=checkbox]");
  await page.waitForSelector("text=you approve up to $2.00", { timeout: 10_000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, "13-maestro-mixed.png"), fullPage: true });
  console.log("shot 13-maestro-mixed");
} finally {
  await browser.close();
  await server.stop();
  net.restore();
  fakeOllama.stop(true);
  fakeCloud.stop(true);
  rmSync(work, { recursive: true, force: true });
}
if (errors.length) {
  console.error(`browser errors:\n${errors.join("\n")}`);
  process.exit(1);
}
console.log("no browser errors");
