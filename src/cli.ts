import { loadEnv } from "./lib/env.ts";
import { run as runExport } from "./tools/studio/export-bundle.ts";
import { run as runImage } from "./tools/studio/image.ts";
import { run as runImport } from "./tools/studio/import-media.ts";
import { run as runNew } from "./tools/studio/new.ts";
import { run as runUi } from "./tools/studio/ui.ts";

loadEnv();

const [cmd, ...rest] = process.argv.slice(2);

if (!cmd || cmd === "ui" || cmd === "start") {
  process.exit(await runUi(cmd ? rest : []));
}

if (cmd === "new") {
  process.exit(await runNew(rest));
}

if (cmd === "image") {
  process.exit(await runImage(rest));
}

if (cmd === "import-media") {
  process.exit(await runImport(rest));
}

if (cmd === "export-bundle") {
  process.exit(await runExport(rest));
}

if (cmd === "-h" || cmd === "--help" || cmd === "help") {
  console.log(
    [
      "AI UGC Studio — Local Production Pipeline",
      "",
      "Commands:",
      "  bun run start [-- --port 7777 --open]   Launch the local Studio UI + API server",
      "  bun run new <slug> --format ugc-ads     Scaffold a new 9:16 UGC project",
      "  bun run src/cli.ts image --prompt-file <f>      Quote and generate image variations through the VidLab adapter",
      "  bun run src/cli.ts import-media <item> <file>   Import a local file you may use when a public fetch was refused",
      "  bun run src/cli.ts export-bundle <project> [--out DIR]   Write the built Montage as a ugc-bundle/1 folder for the editor",
      "  bun run build                           Build the React frontend into apps/studio/dist",
      "  bun run setup                           Install frontend dependencies and build UI",
    ].join("\n"),
  );
  process.exit(0);
}

console.error(`Unknown command: ${cmd}. Run with --help for usage.`);
process.exit(1);
