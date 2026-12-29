/**
 * UGC Formats routes: search, one post's script, and a cover passed through so the page's CSP
 * stays `img-src 'self'`. Upstream's own error text never reaches the browser.
 */
import { FORMAT_SORTS, type FormatSort } from "../../../../../apps/studio/src/lib/contract.ts";
import { isCoverName, isFormatSlug, UgcFormatsError } from "../../../../lib/studio/providers/ugc-formats.ts";
import { baseHeaders, HttpError, json, type RouteContext } from "../http.ts";

async function upstream<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof UgcFormatsError && err.status === 429) throw new HttpError(429, "UGC Formats is busy. Try again in a minute.");
    throw new HttpError(502, "UGC Formats could not be reached. Check your connection and try again.");
  }
}

/** `GET /api/formats?q=&topic=&hook_type=&style=&sort=` */
export async function searchFormatsRoute({ req, url, app }: RouteContext): Promise<Response> {
  const read = (name: string, max: number): string => {
    const value = (url.searchParams.get(name) ?? "").trim();
    if (value.length > max) throw new HttpError(400, `${name} exceeds ${max} characters`);
    return value;
  };
  const sort = read("sort", 10) || "reach";
  if (!FORMAT_SORTS.includes(sort as FormatSort)) throw new HttpError(400, `sort must be one of ${FORMAT_SORTS.join(", ")}`);
  const query = { q: read("q", 100), topic: read("topic", 60), hook_type: read("hook_type", 60), style: read("style", 60), sort: sort as FormatSort };
  return json(await upstream(app.ugcFormats.search(query, req.signal)));
}

/** `GET /api/formats/:slug/script` */
export async function formatScriptRoute({ app, params }: RouteContext): Promise<Response> {
  if (!isFormatSlug(params.slug!)) throw new HttpError(400, "Invalid post");
  return json(await upstream(app.ugcFormats.script(params.slug!)));
}

/** `GET /api/formats/covers/:name`. Not stored here; the browser keeps it for a day. */
export async function formatCoverRoute({ req, app, params }: RouteContext): Promise<Response> {
  if (!isCoverName(params.name!)) throw new HttpError(400, "Invalid cover name");
  const { bytes, mime } = await upstream(app.ugcFormats.cover(params.name!, req.signal));
  return new Response(bytes, { headers: baseHeaders({ "Content-Type": mime, "Cache-Control": "private, max-age=86400" }) });
}
