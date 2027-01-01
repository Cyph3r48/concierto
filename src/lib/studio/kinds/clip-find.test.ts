/** `clip-find`: what it accepts, what it runs, and what it leaves. */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClipFindResult, ClipMoment } from "../../../../apps/studio/src/lib/contract.ts";
import { createStudioRuntime } from "../runtime.ts";
import { createClipFindKind } from "./clip-find.ts";

const root = mkdtempSync(join(tmpdir(), "clip-find-test-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const FOOTAGE = "f_0123456789ab";
const MOMENT: ClipMoment = { title: "The turn", hook: "We were wrong.", why: "It surprises.", score: 82, start: 60, end: 95 };

describe("clip-find", () => {
  test("takes footage only, is simulated by default, and a paid model needs an approval", () => {
    const kind = createClipFindKind({ bus: undefined as never, projectsDir: root, editsDir: root, env: () => ({ MAESTRO_LLM: "anthropic" }) });
    expect(kind.parse({ footage: FOOTAGE })).toEqual({ footage: FOOTAGE, brief: "", simulate: true, approved_usd: null, title: null, youtube: null, length: null });
    expect(kind.parse({ footage: FOOTAGE, title: "A talk", youtube: "dQw4w9WgXcQ" })).toMatchObject({ title: "A talk", youtube: "dQw4w9WgXcQ" });
    expect(() => kind.parse({ footage: FOOTAGE, youtube: "https://evil.example" })).toThrow(/YouTube video id/);
    expect(() => kind.parse({ footage: "../x" })).toThrow(/footage must be an id/);
    expect(() => kind.parse({ footage: FOOTAGE, bundle: "export/bundle-r1" })).toThrow(/Unknown field/);
    expect(() => kind.parse({ footage: FOOTAGE, simulate: false })).toThrow(/paid model/);
    expect(kind.parse({ footage: FOOTAGE, simulate: false, approved_usd: 2 }).simulate).toBe(false);
  });

  test("runs the editor on the footage, reports how far it has listened, and leaves the moments", async () => {
    const calls: string[][] = [];
    const seen: string[] = [];
    let problem: string | null = "Speech recognition is not downloaded yet.";
    const rt = createStudioRuntime({
      projectsDir: join(root, "projects"), editsDir: join(root, "edits"), llmEnv: () => ({ ANTHROPIC_API_KEY: "sk-ant-0123456789" }),
      speech: { problem: async () => problem, download: async () => undefined },
      moments: async (args, { env, onLine }) => {
        calls.push(args);
        expect(env.ANTHROPIC_API_KEY).toBeUndefined();
        for (const line of ["progress 0.5", "noise", "progress 1"]) onLine!(line);
        writeFileSync(args[args.indexOf("--out") + 1]!, JSON.stringify({ words: 9, moments: [MOMENT] }));
      },
    });
    rt.bus.subscribe((e) => { if (e.type === "job" && e.data.progress_label) seen.push(e.data.progress_label); });
    mkdirSync(join(rt.editsDir, "footage", FOOTAGE), { recursive: true });
    writeFileSync(join(rt.editsDir, "footage", FOOTAGE, "footage.mp4"), "video");

    const queued = await rt.runner.enqueue({ kind: "clip-find", input: { footage: FOOTAGE, brief: "--simulate", length: "minute" } });
    expect(await rt.runner.wait(queued.id)).toMatchObject({ state: "failed", retryable: true });
    expect(calls).toHaveLength(0);
    problem = null;
    rt.runner.retry(queued.id);
    const done = await rt.runner.wait(queued.id);
    expect(done).toMatchObject({ state: "succeeded", error: null });
    expect(done.result as ClipFindResult).toEqual({ moments: [MOMENT], simulated: true });
    expect(calls[0]).toContain("--brief=--simulate");
    expect(calls[0]!.join(" ")).toContain("--length 60-90");
    expect(seen).toContain("Picking the best moments");

    const gone = await rt.runner.wait((await rt.runner.enqueue({ kind: "clip-find", input: { footage: "f_000000000000" } })).id);
    expect(gone).toMatchObject({ state: "failed", retryable: false });
    expect(gone.error).toContain("footage is gone");
    rt.close();
  });
});
