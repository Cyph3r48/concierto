/**
 * `library.download`: bring one item's media onto disk through the controlled downloader,
 * build its playback proxy and cover, and fill any project reference that was saved before it
 * landed. When the platform refuses (401, 403, 429, a sign-in page) the job still completes:
 * the item is marked unavailable with an actionable status and the operator imports a local
 * file. There is no cookie or browser-session fallback. Free and local.
 */
import type { JobKind } from "../jobs.ts";
import { ensureMedia } from "../research/media.ts";
import { syncReferenceFiles } from "../research/references.ts";
import { announceItem, parseItemInput, type ResearchServices } from "./services.ts";

export function createLibraryDownloadKind(services: ResearchServices): JobKind<{ item_id: string }> {
  return {
    kind: "library.download",
    step: "research",
    lane: "local-media",
    parse: parseItemInput,
    async run({ input, progress }) {
      const row = await ensureMedia(services.library, input.item_id, { progress, downloader: services.downloader });
      announceItem(services, input.item_id);
      const projects = await syncReferenceFiles(services.projectsDir, services.library, input.item_id);
      return {
        result: {
          item_id: input.item_id,
          media_file: row.media_file,
          proxy_file: row.proxy_file,
          projects,
          media_unavailable: row.media_status ? { status: row.media_status, message: row.media_note } : null,
        },
      };
    },
  };
}
