/** The product photo import, with the real ffmpeg: what is kept, what is stripped, and what is refused. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectDetail } from "../../../../../apps/studio/src/lib/contract.ts";
import { createStudioProject, mutateProject, type StudioAsset } from "../../../../lib/studio-project.ts";
import { probeMedia } from "../../../../lib/studio-media.ts";
import { localMediaTools } from "../../../../lib/studio/media-tools.ts";
import { createStudioServer, type StudioServerHandle } from "../../ui.ts";
import { MAX_PHOTO_BYTES } from "./photo.ts";

const root = mkdtempSync(join(tmpdir(), "photo-import-"));
const projectsDir = join(root, "projects");
let server: StudioServerHandle;
let key: string;
let assets: string;

async function picture(name: string, size: string, filter = "null"): Promise<Buffer> {
  const out = join(root, name);
  const p = Bun.spawn(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", `color=c=red:s=${size}`, "-frames:v", "1", "-vf", filter, out]);
  if ((await p.exited) !== 0) throw new Error("ffmpeg");
  return readFileSync(out);
}

/** A phone's Exif block: held sideways (orientation 6), with a camera name and a GPS position. */
function phoneTiff(): Buffer {
  const tiff = Buffer.alloc(110);
  tiff.write("II*\0", 0, "latin1");
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(3, 8);
  const entry = (at: number, tag: number, type: number, count: number, value: number) => {
    tiff.writeUInt16LE(tag, at);
    tiff.writeUInt16LE(type, at + 2);
    tiff.writeUInt32LE(count, at + 4);
    tiff.writeUInt32LE(value, at + 8);
  };
  entry(10, 0x010f, 2, 12, 90); // Make → "PLANTEDCAM"
  entry(22, 0x0112, 3, 1, 6); // Orientation
  entry(34, 0x8825, 4, 1, 50); // GPS block
  tiff.writeUInt16LE(1, 50);
  entry(52, 0x001d, 2, 8, 102); // GPSDateStamp → "GPSHERE"
  tiff.write("PLANTEDCAM\0\0", 90, "latin1");
  tiff.write("GPSHERE\0", 102, "latin1");
  return tiff;
}

function withExif(jpeg: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), phoneTiff()]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}

/** The same block in a PNG's eXIf chunk, right after its header chunk. */
function withPngExif(png: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from("eXIf", "latin1"), phoneTiff()]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length - 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(Bun.hash.crc32(body));
  return Buffer.concat([png.subarray(0, 33), size, body, crc, png.subarray(33)]);
}

const asset = (id: string, kind: StudioAsset["kind"]): StudioAsset => ({ id, kind, prompt: "", model: null, approved: false, rejected: false, note: null, hero_version: null, seed_refs: [], versions: [] }) as StudioAsset;
const send = (id: string, body: Uint8Array | string, origin = server.url) => fetch(`${server.url}/api/projects/${key}/assets/${id}/photo`, { method: "POST", headers: { origin, "content-type": "image/jpeg" }, body: body as BodyInit });

beforeAll(async () => {
  server = createStudioServer({ port: 0, projectsDir, libraryDir: join(root, "library"), editsDir: join(root, "edits"), watch: false, services: { keyEnv: () => undefined } });
  const made = createStudioProject({ slug: "photo", format: "ugc-ads", projectsDir, date: "2026-01-01", title: "Photo", brief: { goal: "g", product: "p" } });
  key = made.project.dirName;
  assets = join(made.projectDir, "assets");
  await mutateProject(key, (p) => void (p.assets = [asset("jar", "product"), asset("creator", "character")]), { projectsDir });
});
afterAll(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

test("a phone photo becomes an upright, smaller version with no location or camera in it", async () => {
  const photo = withExif(await picture("phone.jpg", "3000x1500"));
  expect(photo.includes("GPSHERE")).toBe(true);
  const res = await send("jar", photo);
  expect(res.status).toBe(201);
  const jar = ((await res.json()) as ProjectDetail).project.assets.find((a) => a.id === "jar")!;
  expect(jar.versions).toMatchObject([{ version: 1, file: "assets/jar-v1.jpg", op: "import", job_id: null, price_usd: null }]);
  expect(jar.hero_version).toBeNull();
  const kept = readFileSync(join(assets, "jar-v1.jpg"));
  for (const word of ["GPSHERE", "PLANTEDCAM", "Exif"]) expect(kept.includes(word)).toBe(false);
  // Held sideways: 3000x1500 stands up, inside 2048.
  expect(await probeMedia(join(assets, "jar-v1.jpg"))).toMatchObject({ width: 1024, height: 2048 });
  expect(readdirSync(assets).sort()).toEqual(["jar-v1.jpg", "jar-v1.thumb.jpg"]);
});

test("a PNG's location and camera go too, and it is turned upright", async () => {
  const photo = withPngExif(await picture("phone.png", "300x200"));
  expect(photo.includes("GPSHERE")).toBe(true);
  const saved = join(root, "phone-exif.png");
  writeFileSync(saved, photo);
  const out = join(root, "clean.png");
  await localMediaTools.photo(saved, out, ".png");
  const kept = readFileSync(out);
  for (const word of ["GPSHERE", "PLANTEDCAM", "eXIf", "iCCP"]) expect(kept.includes(word)).toBe(false);
  expect([kept.readUInt32BE(16), kept.readUInt32BE(20)]).toEqual([200, 300]);
});

test("ffmpeg is held to the reader of the type the bytes gave", async () => {
  const png = join(root, "plain.png");
  await picture("plain.png", "64x64");
  await expect(localMediaTools.photo(png, join(root, "x.jpg"), ".jpg")).rejects.toThrow("ffmpeg failed");
});

test("a cut-out PNG keeps its transparency and is the next version; a small one is not enlarged", async () => {
  const res = await send("jar", await picture("cut.png", "300x200", "format=rgba,colorchannelmixer=aa=0.5"));
  expect(res.status).toBe(201);
  expect(((await res.json()) as ProjectDetail).project.assets[0]!.versions.map((v) => v.file)).toEqual(["assets/jar-v1.jpg", "assets/jar-v2.png"]);
  const kept = readFileSync(join(assets, "jar-v2.png"));
  expect([kept.readUInt32BE(16), kept.readUInt32BE(20), kept[25]]).toEqual([300, 200, 6]); // 6: RGB with alpha
});

test("refused, with nothing left behind", async () => {
  const before = readdirSync(assets).sort();
  const jpeg = await picture("small.jpg", "64x64");
  expect((await send("creator", jpeg)).status).toBe(400);
  expect((await send("nothing", jpeg)).status).toBe(404);
  expect((await send("jar", jpeg, "https://evil.example")).status).toBe(403);
  expect((await send("jar", "#EXTM3U\nfile:///etc/passwd")).status).toBe(400);
  expect((await send("jar", Buffer.from("\0\0\0\x18ftypheic\0\0\0\0", "latin1"))).status).toBe(400);
  expect((await send("jar", Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from("not a photo")]))).status).toBe(400);
  expect((await send("jar", new Uint8Array(MAX_PHOTO_BYTES + 1))).status).toBe(413);
  expect(readdirSync(assets).sort()).toEqual(before);
});
