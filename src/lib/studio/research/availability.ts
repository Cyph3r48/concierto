/**
 * Why a library item's media is not on disk, in words an operator can act on.
 *
 * A failed public fetch is an outcome, not a crash: the item keeps its link and its notes,
 * its media is marked unavailable with one of these statuses, and the operator imports a
 * local file they are authorized to use. Studio never retries a refusal with a browser
 * session, a cookie jar or any other credential.
 */
import { DownloadError, type DownloadErrorCode } from "../net/downloader.ts";

export const MEDIA_STATUSES = [
  "unauthorized",
  "sign_in_required",
  "forbidden",
  "rate_limited",
  "not_found",
  "expired",
  "blocked",
  "unusable",
  "unreachable",
  "no_source",
] as const;
export type MediaStatus = (typeof MEDIA_STATUSES)[number];

export interface Availability {
  status: MediaStatus;
  /** Plain words, with the next step. Safe to store and to show: it never holds a query string. */
  message: string;
}

const IMPORT = "Import a local file you are authorized to use.";

const BY_CODE: Record<DownloadErrorCode, { status: MediaStatus; say: string }> = {
  unauthorized: { status: "unauthorized", say: "The platform asked for a sign-in (HTTP 401)." },
  sign_in_required: { status: "sign_in_required", say: "The platform answered with a sign-in page instead of the media." },
  forbidden: { status: "forbidden", say: "The platform refused the request (HTTP 403)." },
  rate_limited: { status: "rate_limited", say: "The platform is limiting requests (HTTP 429). Try again later, or import a file now." },
  not_found: { status: "not_found", say: "The media is gone from the platform (HTTP 404)." },
  expired: { status: "expired", say: "The media link has expired. Run the search again for a fresh link, or import a file." },
  policy_url: { status: "blocked", say: "The media address is not a valid URL." },
  policy_scheme: { status: "blocked", say: "The media address is not https." },
  policy_port: { status: "blocked", say: "The media address uses a port other than 443." },
  policy_credentials: { status: "blocked", say: "The media address carries embedded credentials." },
  policy_ip_literal: { status: "blocked", say: "The media address is a raw IP address." },
  policy_host: { status: "blocked", say: "The media host is not on the reviewed allowlist for this platform." },
  non_public_address: { status: "blocked", say: "The media host resolves to a non-public address." },
  redirect_loop: { status: "blocked", say: "The media address redirects in a loop." },
  too_many_redirects: { status: "blocked", say: "The media address redirects too many times." },
  bad_redirect: { status: "blocked", say: "The media address redirects somewhere invalid." },
  not_media: { status: "unusable", say: "The link did not deliver an image, video or audio file." },
  type_not_allowed: { status: "unusable", say: "The link delivered a file type this item cannot use." },
  playlist_unsupported: { status: "unusable", say: "The video is a streaming playlist (HLS or DASH), which Studio does not fetch." },
  too_large: { status: "unusable", say: "The file is larger than the size limit." },
  empty: { status: "unusable", say: "The platform sent an empty file." },
  http_error: { status: "unreachable", say: "The platform answered with an error." },
  network: { status: "unreachable", say: "The platform could not be reached." },
  dns_failed: { status: "unreachable", say: "The platform's host name could not be resolved." },
  timeout: { status: "unreachable", say: "The platform took too long to answer." },
  aborted: { status: "unreachable", say: "The download was canceled." },
};

/** The availability a refused or failed download means; null for an error that is not a download's. */
export function availabilityOf(err: unknown): Availability | null {
  if (!(err instanceof DownloadError)) return null;
  const known = BY_CODE[err.code];
  return { status: known.status, message: `${known.say} ${IMPORT}` };
}

export const NO_SOURCE: Availability = { status: "no_source", message: `The scrape did not include a media address. ${IMPORT}` };
