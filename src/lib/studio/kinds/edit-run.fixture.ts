/** A stand-in for the editor CLI: writes scripted SceneEvents a little at a time, then a result bundle. */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeBundle } from "../../../../packages/bundle/src/index.ts";
import { mp4 } from "../montage/built-project.fixture.ts";
import type { EditorRun, EditorRunner } from "./edit-run.ts";

const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();

/** A short but well-formed job: start, phases, a handoff, a ticket the user must settle, done. */
export const SCRIPT = [
  { kind: "job.start", msg: "Job started.", plan: [{ phase: "ingest", agents: ["archivist"] }], duration: 8 },
  { kind: "phase", msg: "Ingest.", phase: "ingest" },
  { kind: "handoff", msg: "Maestro hands the footage to Reel.", from: "director", to: "archivist", task: "Index the footage" },
  { kind: "phase", msg: "Critique.", phase: "critique" },
  { kind: "ticket", msg: "Ticket t1 is escalated.", ticket: { id: "t1", agent: "cutter", tl: [1, 2], rubricRef: "cap-len", note: "Caption too long", round: 3, status: "escalated" } },
  { kind: "job.done", msg: "Done, score 81.", score: 81 },
].map((e, i) => ({ t: at(i), ...e }));

export interface FakeEditorOptions {
  /** Called with the run before it writes anything; throw to fail it, or await to hold it. */
  before?: (run: EditorRun) => Promise<void> | void;
  /** How many of SCRIPT's events to write (default all). */
  events?: number;
  everyMs?: number;
  /** Events to write instead of SCRIPT (its `events` limit still applies). */
  script?: typeof SCRIPT;
  /** Written into the result as its revision. */
  revision?: number;
  calls?: EditorRun[];
}

export function fakeEditor(options: FakeEditorOptions = {}): EditorRunner {
  return async (run) => {
    options.calls?.push(run);
    await options.before?.(run);
    const dir = join(run.jobDir, "project", "run");
    mkdirSync(dir, { recursive: true });
    const script = options.script ?? SCRIPT;
    for (const e of script.slice(0, options.events ?? script.length)) {
      appendFileSync(join(dir, "events.ndjson"), `${JSON.stringify(e)}\n`);
      await new Promise((r) => setTimeout(r, options.everyMs ?? 25));
    }
    const media = join(run.jobDir, "fake-render.mp4");
    writeFileSync(media, mp4(5));
    const revision = options.revision ?? 2;
    const done = writeBundle(join(dir, "result", `bundle-r${revision}`), {
      projectId: "fake",
      revision,
      producedBy: "editor",
      canvas: { width: 1080, height: 1920 },
      frameRate: { num: 30, den: 1 },
      assets: [{ id: "clip", source: media, kind: "video", duration: 8_000_000 }],
      tracks: [{ id: "video", kind: "video", items: [{ id: "v1", assetId: "clip", srcIn: 0, srcOut: 8_000_000, at: 0 }] }],
      captions: { cues: [], styles: {}, srtText: "" },
      render: { source: media, duration: 8_000_000, loudnessLufs: -14 },
      unsupported: ["a note the editor carried"],
    });
    if (!done.ok) throw new Error(`fake result bundle: ${done.errors.map((x) => x.message).join("; ")}`);
  };
}
