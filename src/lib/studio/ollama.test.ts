import { afterAll, expect, test } from "bun:test";
import { pullOllama } from "./ollama.ts";

const servers: Array<ReturnType<typeof Bun.serve>> = [];
afterAll(() => servers.forEach((s) => s.stop(true)));
const serve = (body: () => ReadableStream) => {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(body()) });
  servers.push(s);
  return `http://127.0.0.1:${s.port}`;
};
const lines = (...l: object[]) => () => new ReadableStream({ start: (c) => { for (const x of l) c.enqueue(new TextEncoder().encode(`${JSON.stringify(x)}\n`)); c.close(); } });

test("progress is completed over total across every layer seen so far, never above 1", async () => {
  const root = serve(lines(
    { status: "pulling a", digest: "a", total: 3_000_000_000, completed: 1_500_000_000 },
    { status: "pulling b", digest: "b", total: 1_000_000_000, completed: 0 },
    { status: "pulling a", digest: "a", total: 3_000_000_000, completed: 3_000_000_000 },
    { status: "pulling b", digest: "b", total: 1_000_000_000, completed: 9_000_000_000 },
    { status: "success" },
  ));
  const seen: Array<[number, string]> = [];
  await pullOllama(root, "m", (p) => seen.push([Math.round(p.fraction * 1000) / 1000, p.label]), new AbortController().signal);
  expect(seen.map((s) => s[0])).toEqual([0.5, 0.375, 0.75, 1, 1]);
  expect(seen[0]![1]).toBe("pulling a: 1.5 GB of 3.0 GB");
});

test("a download that goes quiet is stopped with a plain message", async () => {
  const root = serve(() => new ReadableStream({ start: (c) => { c.enqueue(new TextEncoder().encode('{"status":"pulling manifest"}\n')); } }));
  await expect(pullOllama(root, "m", () => {}, new AbortController().signal, 80)).rejects.toThrow(/stopped sending data/);
});

test("a server that is not there is reported with how to start it", async () => {
  await expect(pullOllama("http://127.0.0.1:1", "m", () => {}, new AbortController().signal)).rejects.toThrow(/not reachable.*ollama serve/);
});
