import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTranscriber, wordsToSegments } from "./transcribe.ts";

const word = (text: string, start: number, end = start + 0.2) => ({ text: ` ${text}`, start, end });

describe("wordsToSegments", () => {
  const texts = (words: ReturnType<typeof word>[]) => wordsToSegments(words).map((s) => s.text);

  test("starts a new line after a sentence ends", () => {
    expect(texts([word("Wait.", 0), word('"Really?"', 0.3), word("Yes!", 0.6), word("ok", 0.9)])).toEqual(["Wait.", '"Really?"', "Yes!", "ok"]);
  });

  test("starts a new line after a pause of 0.8 s, not a shorter one", () => {
    expect(texts([word("a", 1.1, 1.3), word("b", 2.09), word("c", 3.09)])).toEqual(["a b", "c"]);
    expect(texts([word("a", 1.1, 1.3), word("b", 2.1)])).toEqual(["a", "b"]);
  });

  test("holds at most 14 words and keeps the first start and last end", () => {
    const lines = wordsToSegments(Array.from({ length: 15 }, (_, i) => word("w", i * 0.25)));
    expect(lines.map((l) => [l.text.split(" ").length, l.start, l.end])).toEqual([[14, 0, 3.45], [1, 3.5, 3.7]]);
  });

  test("joins the pieces of one word, even after a full stop", () => {
    const piece = (text: string, start: number) => ({ text, start, end: start + 0.1 });
    expect(texts([word("grass", 0), piece("-fed", 0.2), word("at", 0.4), word("1.", 0.6), piece("5", 0.8)])).toEqual(["grass-fed at 1.5"]);
  });

  test("no words, no lines", () => expect(wordsToSegments([])).toEqual([]));
});

describe("the transcriber", () => {
  let root: string;
  let bin: string;
  const env = () => ({ PATH: `${bin}:/bin`, ANTHROPIC_API_KEY: "sk-ant-secret", HTTPS_PROXY: "http://proxy" });
  /** A stand-in for `uv`: `check` answers speechProblem, `transcribe` is what running transcribe.py does. */
  const fakeUv = (check: string, transcribe: string) => {
    writeFileSync(join(bin, "uv"), `#!/bin/sh\ncase "$*" in\n*"speech.py check") ${check};;\n*transcribe.py*--vad) ${transcribe};;\nesac\n`);
    chmodSync(join(bin, "uv"), 0o755);
    fakeProbe("echo 1");
  };
  const fakeProbe = (body: string) => {
    writeFileSync(join(bin, "ffprobe"), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, "ffprobe"), 0o755);
  };
  const words = `echo '[{"text":" Hello","start":0.204,"end":0.5},{"text":" there.","start":0.5,"end":0.9}]'`;
  const offline = () => createTranscriber({ mlx: () => null, env: env() });

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "studio-transcribe-"));
    bin = join(root, "bin");
    mkdirSync(bin);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("without mlx_whisper it reads the words with the editor's faster-whisper, voice filter on", async () => {
    fakeUv("exit 0", words);
    const got = await offline()("video.mp4", {});
    expect(got).toMatchObject({ text: "Hello there.", language: null, segments: [{ start: 0.2, end: 0.9, text: "Hello there." }] });
  });

  test("a video with no speech is an empty transcript", async () => {
    fakeUv("exit 0", "echo '[]'");
    expect(await offline()("video.mp4", {})).toMatchObject({ text: "", segments: [] });
  });

  test("a video with no sound track is an empty transcript, without starting the speech reader", async () => {
    fakeUv("exit 0", "exit 1");
    fakeProbe(":");
    expect(await offline()("video.mp4", {})).toMatchObject({ text: "", segments: [] });
  });

  test("uses mlx_whisper when it is installed", async () => {
    fakeUv("exit 0", words);
    const mlx = join(bin, "mlx_whisper");
    writeFileSync(mlx, `#!/bin/sh\nwhile [ "$1" != --output-dir ]; do shift; done\necho '{"text":"from mlx","segments":[]}' > "$2/video.json"\n`);
    chmodSync(mlx, 0o755);
    expect((await createTranscriber({ mlx: () => mlx, env: env() })("video.mp4", {})).text).toBe("from mlx");
  });

  test("a model that is not downloaded says where to download it", async () => {
    fakeUv("echo no model >&2; exit 1", words);
    await expect(offline()("video.mp4", {})).rejects.toThrow('press "Download speech recognition"');
  });

  test("the child gets no key or proxy and is told to stay offline", async () => {
    fakeUv("exit 0", `/usr/bin/env > "${root}/env"; ${words}`);
    await offline()("video.mp4", {});
    const seen = readFileSync(join(root, "env"), "utf8");
    expect(seen).toContain("UV_OFFLINE=1");
    expect(seen).toContain("HF_HUB_OFFLINE=1");
    expect(seen).not.toContain("sk-ant-secret");
    expect(seen).not.toContain("HTTPS_PROXY");
  });

  test("cancel stops the process", async () => {
    fakeUv("exit 0", `echo $$ > "${root}/pid"; exec sleep 30`);
    const cancel = new AbortController();
    const running = offline()("video.mp4", { signal: cancel.signal });
    const failed = running.then(() => "finished", (e: Error) => e.message);
    while (!existsSync(join(root, "pid")) || !readFileSync(join(root, "pid"), "utf8").trim()) await Bun.sleep(10);
    const pid = Number(readFileSync(join(root, "pid"), "utf8"));
    cancel.abort();
    expect(await failed).toContain("abort");
    await Bun.sleep(100);
    expect(() => process.kill(pid, 0)).toThrow();
  });
});
