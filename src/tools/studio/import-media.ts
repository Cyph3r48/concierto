/**
 * `bun run src/cli.ts import-media <item-id> <file>` — the way forward when a public fetch
 * was refused: put a local file you are authorized to use in the item's place. No network, no keys.
 */
import { studioDbPath } from "../../lib/studio/db.ts";
import { libraryDirPath } from "../../lib/studio/research/library.ts";
import { importLocalMedia } from "../../lib/studio/research/media.ts";
import { createStudioRuntime } from "../../lib/studio/runtime.ts";

export async function run(args: string[]): Promise<number> {
  const [itemId, file] = args;
  if (!itemId || !file || args.length !== 2) {
    console.error("Usage: bun run src/cli.ts import-media <item-id> <file>");
    return 1;
  }
  const runtime = createStudioRuntime({ dbPath: studioDbPath(), libraryDir: libraryDirPath(), kinds: [] });
  try {
    const row = await importLocalMedia(runtime.library, itemId, file);
    console.log(`Imported into ${row.id}: ${row.media_file}`);
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  } finally {
    runtime.close();
  }
}
