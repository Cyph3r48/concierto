/**
 * Calls that carry a provider credential (VidLab's bearer token, Apify's token, ElevenLabs'
 * key). The credential goes to one exact origin and nowhere else, and a redirect is never
 * followed: an answer that redirects an authenticated call is an error the caller reports.
 * Output files are different. They are fetched by `net/downloader.ts`, with a fresh request
 * that carries no credential.
 */

export class RedirectRefused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** `https://host[:port]` of an approved API base URL; throws unless it is a plain https origin. */
export function approvedOrigin(baseUrl: string): string {
  const url = new URL(baseUrl);
  if (url.protocol !== "https:") throw new Error(`Provider base URL must be https: ${url.protocol}//${url.host}`);
  if (url.username || url.password || url.search || url.hash) throw new Error("Provider base URL must not carry credentials, a query or a fragment");
  return url.origin;
}

export interface AuthedFetchOptions {
  origin: string;
  fetch?: typeof fetch;
}

/**
 * A `fetch` bound to one origin. Refuses any URL on another origin before sending a byte,
 * sends `redirect: "manual"`, and turns a redirect answer into `RedirectRefused`.
 */
export function createAuthedFetch(options: AuthedFetchOptions): (url: string, init?: RequestInit) => Promise<Response> {
  const inner = options.fetch ?? fetch;
  return async (url, init = {}) => {
    const target = new URL(url);
    if (target.origin !== options.origin) throw new Error(`Refusing to send credentials to ${target.origin}; only ${options.origin} is approved`);
    const res = await inner(url, { ...init, redirect: "manual" });
    if (res.type === "opaqueredirect" || REDIRECTS.has(res.status)) {
      await res.body?.cancel().catch(() => {});
      throw new RedirectRefused(res.status, `${target.origin}${target.pathname} answered with a redirect (${res.status}); authenticated calls do not follow redirects`);
    }
    return res;
  };
}
