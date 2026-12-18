/**
 * `bun run src/cli.ts export-bundle <project> [--out DIR]`: write a built Montage as a
 * `ugc-bundle/1` folder for the editor. Needs no network, no keys and no running Studio.
 */
import { ExportRefusal, exportBundle } from "../../lib/studio/montage/export-bundle.ts";

export async function run(args: string[]): Promise<number> {
  const rest = [...args];
  const flag = rest.indexOf("--out");
  const outDir = flag >= 0 ? rest.splice(flag, 2)[1] : undefined;
  if (rest.length !== 1 || (flag >= 0 && !outDir)) {
    console.error("Usage: bun run src/cli.ts export-bundle <project> [--out DIR]");
    return 1;
  }
  try {
    const { bundle, dir } = await exportBundle(rest[0]!, { outDir });
    console.log(`Exported revision ${bundle.revision} of ${bundle.projectId}: ${dir}`);
    console.log(`${bundle.assets.length} assets, ${bundle.tracks.length} tracks, ${bundle.captions.cues.length} cues`);
    for (const u of bundle.unsupported) console.log(`  unsupported: ${u}`);
    return 0;
  } catch (err) {
    console.error(err instanceof ExportRefusal || err instanceof Error ? err.message : String(err));
    return 1;
  }
}
