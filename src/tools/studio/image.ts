/**
 * `bun run src/cli.ts image` — quote and generate image variations through the VidLab adapter.
 *
 * This is what the `ugc-ref-prompt` skill runs after it has drafted a prompt. Everything goes
 * through `providers/vidlab.ts`: the key reaches the VidLab API origin only, redirects on
 * keyed calls are refused, and each finished file is fetched by the controlled downloader
 * with no credential. Without `--max-total-usd` it only prints the quote and spends nothing.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { DEFAULT_MODELS } from "../../../apps/studio/src/lib/contract.ts";
import { createVidlab, fitInput } from "../../lib/studio/providers/vidlab.ts";
import { resolveProviderKey } from "../../lib/studio/provider-keys.ts";
import { createSettingsStore, settingsPath } from "../../lib/studio/settings.ts";

const HELP = [
  "bun run src/cli.ts image --prompt-file <file> [options]",
  "",
  "  --aspect <w:h>          aspect ratio (default 9:16)",
  "  --takes <1-4>           variations to make (default 1)",
  "  --model <id>            image model (default: Studio's default, else VidLab's featured one)",
  "  --out-dir <dir>         where finished images go (default outputs)",
  "  --max-total-usd <n>     approve spending up to n USD in total; without it only the quote is printed",
].join("\n");

export async function run(args: string[]): Promise<number> {
  const opt = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "-h" || arg === "--help") {
      console.log(HELP);
      return 0;
    }
    if (!arg.startsWith("--") || args[i + 1] === undefined) {
      console.error(`Bad option: ${arg}\n${HELP}`);
      return 1;
    }
    opt.set(arg.slice(2), args[++i]!);
  }
  const promptFile = opt.get("prompt-file");
  if (!promptFile) {
    console.error(HELP);
    return 1;
  }
  const prompt = readFileSync(resolve(promptFile), "utf8").trim();
  const takes = Math.max(1, Math.min(4, Number(opt.get("takes") ?? 1) || 1));
  const approved = opt.has("max-total-usd") ? Number(opt.get("max-total-usd")) : null;
  if (approved !== null && !(approved > 0)) {
    console.error("--max-total-usd must be a positive number");
    return 1;
  }
  const outDir = resolve(opt.get("out-dir") ?? "outputs");

  const settings = createSettingsStore(settingsPath());
  const vidlab = createVidlab({ apiKey: () => resolveProviderKey("vidlab", settings.providerKeys()) });
  const list = await vidlab.models("image");
  const asked = opt.get("model");
  const model = asked ? list.find((m) => m.id === asked) : (list.find((m) => m.id === DEFAULT_MODELS.image) ?? list.find((m) => m.featured) ?? list[0]);
  if (!model) {
    console.error(`VidLab does not list the image model ${asked ?? DEFAULT_MODELS.image}`);
    return 1;
  }
  const input = fitInput(model, { prompt, aspect_ratio: opt.get("aspect") ?? "9:16" });
  const quote = await vidlab.quote({ model: model.id, input });
  const total = quote.quoted_usd * takes;
  console.log(`Quote: ${model.id} $${quote.quoted_usd.toFixed(4)} per image x ${takes} = $${total.toFixed(4)}`);
  if (!quote.enough_credit) {
    console.error("VidLab balance is too low for this generation.");
    return 1;
  }
  if (approved === null) {
    console.log("Nothing was generated. Re-run with --max-total-usd <n> (at least the total above) to approve the spend.");
    return 0;
  }
  if (approved < total) {
    console.error(`--max-total-usd $${approved} is below the quoted total $${total.toFixed(4)}; nothing was generated.`);
    return 1;
  }

  for (let n = 1; n <= takes; n++) {
    const started = await vidlab.generate({ model: model.id, input, max_cost_usd: quote.quoted_usd, idemKey: randomUUID() });
    const done = await vidlab.wait(started.id);
    if (done.status !== "succeeded") {
      console.error(`Take ${n} failed: ${done.error?.message ?? "the generation failed"} (nothing was charged)`);
      return 1;
    }
    const link = done.outputs[0]?.url;
    const ext = (link && extname(new URL(link).pathname)) || ".png";
    const dest = join(outDir, `gen_${String(n).padStart(2, "0")}_${started.id}${ext}`);
    // The signed link from the last poll is fetched by the downloader with no key.
    const saved = await vidlab.download(started.id, dest, { outputUrl: link });
    console.log(`[${n}/${takes}] saved ${dest} (${saved.bytes} bytes)`);
  }
  return 0;
}
