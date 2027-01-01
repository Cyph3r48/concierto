/** YouTube routes: search for videos to clip, and a thumbnail passed through so the page's CSP stays `img-src 'self'`. Google's own error text never reaches the browser. */
import { YOUTUBE_ID_RE, YOUTUBE_LENGTHS, YOUTUBE_SORTS, type YouTubeLength, type YouTubeSort } from "../../../../../apps/studio/src/lib/contract.ts";
import { ProviderKeyMissing } from "../../../../lib/studio/provider-keys.ts";
import { YouTubeError } from "../../../../lib/studio/providers/youtube.ts";
import { baseHeaders, HttpError, json, type RouteContext } from "../http.ts";

const SAY = {
  limit: [429, "Today's free YouTube searches are used up. They come back at midnight Pacific time."],
  key: [502, "Google refused the YouTube key. Check it in Settings, and that YouTube Data API v3 is turned on for it."],
  down: [502, "YouTube could not be reached. Check your connection and try again."],
} as const;

async function upstream<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof ProviderKeyMissing) throw new HttpError(409, "Add your free YouTube key in Settings to search.", { code: "no_key" });
    const [status, message] = SAY[err instanceof YouTubeError ? err.reason : "down"];
    throw new HttpError(status, message);
  }
}

/** `GET /api/youtube?q=&sort=&length=&reusable=1` */
export async function searchYouTubeRoute({ req, url, app }: RouteContext): Promise<Response> {
  const q = (url.searchParams.get("q") ?? "").trim();
  if (!q || q.length > 100) throw new HttpError(400, "q must be 1 to 100 characters");
  const sort = url.searchParams.get("sort") || "views";
  if (!YOUTUBE_SORTS.includes(sort as YouTubeSort)) throw new HttpError(400, `sort must be one of ${YOUTUBE_SORTS.join(", ")}`);
  const length = url.searchParams.get("length") ?? "";
  if (length && !YOUTUBE_LENGTHS.includes(length as YouTubeLength)) throw new HttpError(400, `length must be one of ${YOUTUBE_LENGTHS.join(", ")}`);
  const videos = await upstream(app.youtube.search({ q, sort: sort as YouTubeSort, length: length as YouTubeLength | "", reusable: url.searchParams.get("reusable") === "1" }, req.signal));
  return json({ videos });
}

/** `GET /api/youtube/covers/:id`. Not stored here; the browser keeps it for a day. */
export async function youtubeCoverRoute({ req, app, params }: RouteContext): Promise<Response> {
  if (!YOUTUBE_ID_RE.test(params.id!)) throw new HttpError(400, "Invalid video id");
  const { bytes, mime } = await upstream(app.youtube.cover(params.id!, req.signal));
  return new Response(bytes, { headers: baseHeaders({ "Content-Type": mime, "Cache-Control": "private, max-age=86400" }) });
}
