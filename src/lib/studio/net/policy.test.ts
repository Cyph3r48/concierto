import { describe, expect, test } from "bun:test";
import { checkDestination, isPublicAddress, PolicyError, redactUrl, SOURCES } from "./policy.ts";

const tiktok = SOURCES.tiktok;

describe("isPublicAddress", () => {
  test.each([
    "127.0.0.1",
    "127.255.255.254",
    "10.0.0.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.0.10",
    "169.254.169.254", // cloud metadata
    "100.64.0.1", // CGNAT
    "100.127.255.255",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "198.18.0.1",
    "::1",
    "::",
    "fe80::1",
    "fc00::1",
    "fd00:ec2::254", // IPv6 metadata
    "::ffff:127.0.0.1", // IPv4-mapped
    "::ffff:10.1.2.3",
    "::ffff:8.8.8.8", // mapped, refused even when the embedded address is public
    "64:ff9b::7f00:1", // NAT64
    "2002:7f00:1::1", // 6to4 embedding 127.0.0.1
    "2001:db8::1",
    "ff02::1",
    "not-an-ip",
    "",
  ])("%s is not public", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  test.each(["93.184.216.34", "8.8.8.8", "1.1.1.1", "172.15.255.255", "172.32.0.1", "100.63.255.255", "100.128.0.1", "2606:4700:4700::1111", "2a00:1450:4001::200e"])("%s is public", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe("checkDestination", () => {
  const code = (raw: string): string | null => {
    try {
      checkDestination(raw, tiktok);
      return null;
    } catch (err) {
      return err instanceof PolicyError ? err.code : "other";
    }
  };

  test("accepts an https URL on an allowlisted host, with or without the explicit port", () => {
    expect(code("https://v16.tiktokcdn.com/a/b.mp4?sig=1")).toBeNull();
    expect(code("https://v16.tiktokcdn.com:443/a.mp4")).toBeNull();
  });

  test.each([
    ["http://v16.tiktokcdn.com/a.mp4", "policy_scheme"],
    ["ftp://v16.tiktokcdn.com/a.mp4", "policy_scheme"],
    ["https://v16.tiktokcdn.com:8443/a.mp4", "policy_port"],
    ["https://user:pw@v16.tiktokcdn.com/a.mp4", "policy_credentials"],
    ["https://user@v16.tiktokcdn.com/a.mp4", "policy_credentials"],
    ["https://127.0.0.1/a.mp4", "policy_ip_literal"],
    ["https://[::1]/a.mp4", "policy_ip_literal"],
    ["https://2130706433/a.mp4", "policy_ip_literal"], // decimal 127.0.0.1
    ["https://0x7f.1/a.mp4", "policy_ip_literal"],
    ["https://169.254.169.254/latest/meta-data", "policy_ip_literal"],
    ["https://tiktokcdn.com/a.mp4", "policy_host"], // the apex is not a subdomain
    ["https://evil-tiktokcdn.com/a.mp4", "policy_host"],
    ["https://tiktokcdn.com.evil.example/a.mp4", "policy_host"],
    ["https://v16.tiktokcdn.com.evil.example/a.mp4", "policy_host"],
    ["https://evil.example/v16.tiktokcdn.com/a.mp4", "policy_host"],
    ["https://localhost/a.mp4", "policy_host"],
    ["not a url", "policy_url"],
  ])("%s -> %s", (raw, expected) => {
    expect(code(raw)).toBe(expected);
  });

  test("a path-restricted host only matches under its prefix", () => {
    const sample = SOURCES["elevenlabs-sample"];
    expect(() => checkDestination("https://storage.googleapis.com/eleven-public-prod/premade/voices/x.mp3", sample)).not.toThrow();
    expect(() => checkDestination("https://storage.googleapis.com/some-other-bucket/x.mp3", sample)).toThrow(PolicyError);
  });
});

describe("redactUrl", () => {
  test("drops the query string and fragment", () => {
    expect(redactUrl("https://cdn.example/a/b.mp4?X-Signature=SECRETSIG&token=abc#frag")).toBe("https://cdn.example/a/b.mp4?…");
    expect(redactUrl("https://cdn.example/a.mp4")).toBe("https://cdn.example/a.mp4");
  });
});

test("UGC Formats covers: its two paths, and nothing else", () => {
  const ugc = SOURCES.ugcformats;
  expect(ugc.kinds).toEqual(["image"]);
  expect(() => checkDestination("https://ugcformatsmedia.com/covers/1.jpg", ugc)).not.toThrow();
  expect(() => checkDestination("https://ugcformatsmedia.com/slides/1/1.webp", ugc)).not.toThrow();
  expect(() => checkDestination("https://ugcformatsmedia.com/videos/1.mp4", ugc)).toThrow(PolicyError);
  expect(() => checkDestination("https://ugcformatsmedia.com.evil.example/covers/1.jpg", ugc)).toThrow(PolicyError);
});

test("YouTube: thumbnails, and never a video host", () => {
  expect(SOURCES.youtube.kinds).toEqual(["image"]);
  expect(() => checkDestination("https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg", SOURCES.youtube)).not.toThrow();
  for (const url of ["https://rr1---sn-abc.googlevideo.com/videoplayback", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://i.ytimg.com/other/x.jpg"]) expect(() => checkDestination(url, SOURCES.youtube)).toThrow(PolicyError);
});
