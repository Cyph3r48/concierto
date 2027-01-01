/**
 * Where Studio may fetch media from, as data, and the checks that apply it.
 *
 * Every server-side request for remote media goes through `net/downloader.ts`, which calls
 * `checkDestination` for the first URL and again for every redirect hop. Nothing here opens a
 * socket. A reviewer reads the `SOURCES` table to see every host Studio can reach for media.
 */
import { isIP } from "node:net";

/**
 * One source of remote media. A host entry is `host`, `*.suffix` (subdomains only, not the
 * apex) or `host/path-prefix/` (the host, limited to paths under the prefix).
 */
export interface SourcePolicy {
  name: SourceName;
  hosts: readonly string[];
  /** File kinds this source may deliver. */
  kinds: readonly MediaKind[];
  maxBytes: number;
  /** The link is a signed, expiring one: a 403 or 410 means it expired, not that access is denied. */
  signed: boolean;
  /** Sent as `Referer` on the first hop. A convention of the CDNs, not a credential. */
  referer?: string;
}

export type MediaKind = "image" | "video" | "audio";
export type SourceName = "tiktok" | "ig" | "pinterest" | "vidlab" | "elevenlabs-sample" | "ugcformats" | "youtube";

const MB = 1024 * 1024;

/**
 * The reviewed allowlists. Adding a host is a code change that SECURITY.md has to explain.
 * The research CDN entries are the hosts the platforms serve public media from; see
 * SECURITY.md for what was verified and how.
 */
export const SOURCES: Readonly<Record<SourceName, SourcePolicy>> = {
  pinterest: {
    name: "pinterest",
    hosts: ["*.pinimg.com"],
    kinds: ["image", "video"],
    maxBytes: 100 * MB,
    signed: false,
    referer: "https://www.pinterest.com/",
  },
  tiktok: {
    name: "tiktok",
    hosts: ["*.tiktokcdn.com", "*.tiktokcdn-us.com"],
    kinds: ["image", "video"],
    maxBytes: 300 * MB,
    signed: false,
    referer: "https://www.tiktok.com/",
  },
  ig: {
    name: "ig",
    hosts: ["*.cdninstagram.com", "*.fbcdn.net"],
    kinds: ["image", "video"],
    maxBytes: 300 * MB,
    signed: false,
    referer: "https://www.instagram.com/",
  },
  vidlab: {
    name: "vidlab",
    hosts: ["vidlab.ai", "*.vidlab.ai"],
    kinds: ["image", "video", "audio"],
    maxBytes: 500 * MB,
    signed: true,
  },
  "elevenlabs-sample": {
    name: "elevenlabs-sample",
    hosts: ["storage.googleapis.com/eleven-public-prod/", "storage.googleapis.com/eleven-public-cdn/"],
    kinds: ["audio"],
    maxBytes: 5 * MB,
    signed: false,
  },
  ugcformats: {
    name: "ugcformats",
    hosts: ["ugcformatsmedia.com/covers/", "ugcformatsmedia.com/slides/"],
    kinds: ["image"],
    maxBytes: 5 * MB,
    signed: false,
  },
  // Thumbnails only. YouTube's video hosts must never be added: its terms do not allow downloading.
  youtube: {
    name: "youtube",
    hosts: ["i.ytimg.com/vi/"],
    kinds: ["image"],
    maxBytes: 5 * MB,
    signed: false,
  },
};

export class PolicyError extends Error {
  constructor(
    readonly code: "policy_url" | "policy_scheme" | "policy_port" | "policy_credentials" | "policy_ip_literal" | "policy_host" | "non_public_address",
    message: string,
  ) {
    super(message);
  }
}

/** A URL for logs and errors: scheme, host and path only. Signed query strings never leave this function. */
export function redactUrl(raw: string | URL): string {
  try {
    const u = typeof raw === "string" ? new URL(raw) : raw;
    return `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ""}${u.pathname}${u.search ? "?…" : ""}`;
  } catch {
    return "(unparseable URL)";
  }
}

const HOSTNAME_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function hostMatches(entry: string, hostname: string, pathname: string): boolean {
  const slash = entry.indexOf("/");
  const hostPart = slash < 0 ? entry : entry.slice(0, slash);
  const prefix = slash < 0 ? null : entry.slice(slash);
  if (prefix && !pathname.startsWith(prefix)) return false;
  if (hostPart.startsWith("*.")) return hostname.endsWith(hostPart.slice(1)) && hostname.length > hostPart.length - 1;
  return hostname === hostPart;
}

/**
 * The static rules for one URL: https, port 443, no credentials, a DNS name (never an IP
 * literal), and a host on the source's allowlist. Returns the parsed URL.
 */
export function checkDestination(raw: string, policy: SourcePolicy): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PolicyError("policy_url", "The address is not a valid URL");
  }
  const shown = redactUrl(url);
  if (url.protocol !== "https:") throw new PolicyError("policy_scheme", `${shown} is not https`);
  if (url.username || url.password) throw new PolicyError("policy_credentials", `${shown} carries embedded credentials`);
  if (url.port && url.port !== "443") throw new PolicyError("policy_port", `${shown} uses port ${url.port}; only 443 is allowed`);
  const host = url.hostname;
  // The URL parser has already turned 0x7f.1, 2130706433 and the like into dotted quads.
  if (host.startsWith("[") || isIP(host) !== 0 || /^[0-9a-fx.]+$/i.test(host)) throw new PolicyError("policy_ip_literal", `${shown} is an IP address, not a host name`);
  if (!HOSTNAME_RE.test(host)) throw new PolicyError("policy_host", `${shown} is not an allowed host name`);
  if (!policy.hosts.some((entry) => hostMatches(entry, host, url.pathname))) {
    throw new PolicyError("policy_host", `${host} is not on the ${policy.name} allowlist`);
  }
  return url;
}

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

function parseV4(text: string): number[] | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const bytes = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return bytes.every((b) => b >= 0 && b <= 255) ? bytes : null;
}

/** An IPv4 or IPv6 text address → its bytes (4 or 16), or null when it is neither. */
export function parseAddress(text: string): number[] | null {
  const raw = text.replace(/^\[|\]$/g, "").split("%")[0]!;
  if (isIP(raw) === 4) return parseV4(raw);
  if (isIP(raw) !== 6) return null;
  let head = raw;
  let tail: number[] = [];
  // A trailing dotted quad (::ffff:1.2.3.4) is two more groups.
  const lastColon = raw.lastIndexOf(":");
  const v4 = raw.includes(".") ? parseV4(raw.slice(lastColon + 1)) : null;
  if (raw.includes(".")) {
    if (!v4) return null;
    head = `${raw.slice(0, lastColon + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = head.split("::");
  const groups = (s: string) => (s ? s.split(":").map((g) => parseInt(g, 16)) : []);
  const first = groups(halves[0]!);
  tail = halves.length === 2 ? groups(halves[1]!) : [];
  const fill = halves.length === 2 ? new Array(8 - first.length - tail.length).fill(0) : [];
  const all = [...first, ...fill, ...tail];
  if (all.length !== 8 || all.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  return all.flatMap((g) => [g >> 8, g & 255]);
}

const V4_BLOCKED: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, including the cloud metadata address 169.254.169.254
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4], // includes 255.255.255.255
];

function inV4(bytes: readonly number[], base: string, bits: number): boolean {
  const b = parseV4(base)!;
  let left = bits;
  for (let i = 0; i < 4 && left > 0; i++, left -= 8) {
    const mask = left >= 8 ? 0xff : (0xff << (8 - left)) & 0xff;
    if ((bytes[i]! & mask) !== (b[i]! & mask)) return false;
  }
  return true;
}

function inV6(bytes: readonly number[], prefix: readonly number[], bits: number): boolean {
  for (let i = 0; i * 8 < bits; i++) {
    const rest = bits - i * 8;
    const mask = rest >= 8 ? 0xff : (0xff << (8 - rest)) & 0xff;
    if ((bytes[i]! & mask) !== ((prefix[i] ?? 0) & mask)) return false;
  }
  return true;
}

// Inside 2000::/3, the special-purpose blocks that are not ordinary public hosts.
const V6_BLOCKED: ReadonlyArray<readonly [number[], number]> = [
  [[0x20, 0x01, 0x00, 0x00], 32], // Teredo
  [[0x20, 0x01, 0x0d, 0xb8], 32], // documentation
  [[0x20, 0x01, 0x00, 0x10], 28], // ORCHID
  [[0x20, 0x02], 16], // 6to4 embeds an IPv4 address we cannot vouch for
  [[0x3f, 0xff], 20], // documentation
];

/**
 * Is this a routable public unicast address? Anything unparseable, reserved or special-purpose
 * is not, which covers loopback, private, link-local, CGNAT, metadata, multicast, IPv4-mapped
 * and NAT64 forms. IPv6 is allowed only inside 2000::/3.
 */
export function isPublicAddress(text: string): boolean {
  const bytes = parseAddress(text);
  if (!bytes) return false;
  if (bytes.length === 4) return !V4_BLOCKED.some(([base, bits]) => inV4(bytes, base, bits));
  if (!inV6(bytes, [0x20], 3)) return false;
  return !V6_BLOCKED.some(([prefix, bits]) => inV6(bytes, prefix, bits));
}

/** Throws unless the host resolved to at least one address and every address is public. */
export function assertPublicAddresses(host: string, addresses: readonly string[]): void {
  if (!addresses.length) throw new PolicyError("non_public_address", `${host} did not resolve to any address`);
  const bad = addresses.find((a) => !isPublicAddress(a));
  if (bad !== undefined) throw new PolicyError("non_public_address", `${host} resolves to a non-public address`);
}
