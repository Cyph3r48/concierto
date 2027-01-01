import { describe, expect, test } from "bun:test";
import type { ClipMoment, Job, SceneEventWire, SceneFrame } from "./contract.ts";
import { clipOf, EMPTY_FEED, endingOf, fromHistory, lengthMiss, liveCost, withFrame } from "./maestro.ts";
import { maestroHref, parseRoute } from "./router.ts";

const ev = (n: number): SceneEventWire => ({ t: `2026-01-01T00:00:0${n}Z`, kind: "note", msg: `m${n}` }) as SceneEventWire;
const frame = (seq: number): SceneFrame => ({ job_id: "j_1", seq, event: ev(seq) });

describe("the Maestro routes", () => {
  test("/maestro is the queue, /maestro/<job> a job page, and neither has a project", () => {
    expect(parseRoute("/maestro")).toMatchObject({ maestro: { job: null }, key: null, step: null });
    expect(parseRoute("/maestro/")).toMatchObject({ maestro: { job: null } });
    expect(parseRoute("/maestro/j_abc123")).toMatchObject({ maestro: { job: "j_abc123" } });
    expect(maestroHref()).toBe("/maestro");
    expect(maestroHref("j_abc123")).toBe("/maestro/j_abc123");
  });
  test("other paths are not Maestro", () => {
    expect(parseRoute("/").maestro).toBeNull();
    expect(parseRoute("/p/some-project/montage").maestro).toBeNull();
  });
});

describe("following a job's scene events", () => {
  test("live frames in order are appended, a repeat is ignored, a skipped one is a gap", () => {
    let feed = { ...EMPTY_FEED, loaded: true };
    for (const seq of [0, 1]) feed = withFrame(feed, frame(seq)) as typeof feed;
    expect(feed.events).toHaveLength(2);
    expect(withFrame(feed, frame(1))).toBe(feed);
    expect(withFrame(feed, frame(3))).toBe("gap");
  });
  test("the history comes first and the frames held while it loaded follow it, once", () => {
    const history = { events: [ev(0), ev(1), ev(2)], next: 3 };
    const feed = fromHistory(history, [frame(4), frame(2), frame(3)]);
    expect(feed).not.toBe("gap");
    if (feed !== "gap") {
      expect(feed.events.map((e) => e.msg)).toEqual(["m0", "m1", "m2", "m3", "m4"]);
      expect(feed.next).toBe(5);
      expect(feed.loaded).toBe(true);
    }
  });
  test("a held frame that skips ahead of the history asks for the history again", () => {
    expect(fromHistory({ events: [ev(0)], next: 1 }, [frame(3)])).toBe("gap");
  });
});

describe("what a live edit costs", () => {
  test("a per-call agent asks for a dollar approval; plans and a local model do not and say so; the providers in use are named", () => {
    expect(liveCost({ billing: "per-call", label: "" })).toEqual({ note: "Live models: you approve up to $2.00.", start: "Start edit · up to $2.00", approved_usd: 2 });
    expect(liveCost({ billing: "plan", label: "" })).toEqual({ note: "No per-call charge (uses your plan's limits).", start: "Start edit", approved_usd: null });
    expect(liveCost({ billing: "free", label: "" })).toEqual({ note: "Free, runs on this computer.", start: "Start edit", approved_usd: null });
    const mixed = liveCost({ billing: "per-call", label: "ChatGPT subscription (plan limits), Claude (billed per use)" });
    expect(mixed.note).toBe("Live models: you approve up to $2.00. ChatGPT subscription (plan limits), Claude (billed per use).");
    expect(mixed.approved_usd).toBe(2);
    expect(liveCost({ billing: "plan", label: "ChatGPT subscription (plan limits), Local model (free, on this computer)" }).approved_usd).toBeNull();
  });
});

test("a clip that misses the length asked for says which way; no choice never misses", () => {
  expect([lengthMiss("medium", 19.2), lengthMiss("medium", 30), lengthMiss("medium", 41), lengthMiss(null, 500), lengthMiss(undefined, 1)]).toEqual(["shorter", null, "longer", null, null]);
});

describe("the clip made from a moment", () => {
  test("is the newest edit of the same footage and the same seconds", () => {
    const moment = { start: 10, end: 40 } as ClipMoment;
    const edit = (id: string, created_at: string, input: object) => ({ id, kind: "edit-run", created_at, input: { footage: "f_1", range: [10, 40], ...input } }) as unknown as Job;
    const jobs = [edit("old", "2026-01-01", {}), edit("new", "2026-01-02", {}), edit("other", "2026-01-03", { range: [10, 41] }), edit("elsewhere", "2026-01-04", { footage: "f_2" }), edit("whole", "2026-01-05", { range: null })];
    expect(clipOf(jobs, "f_1", moment)?.id).toBe("new");
    expect(clipOf([], "f_1", moment)).toBeUndefined();
  });
});

describe("the page ends a scene the editor could not", () => {
  const job = (state: Job["state"], extra: Partial<Job> = {}) => ({ id: "j_1", state, error: null, finished_at: "2026-01-01T00:09:00.000Z", ...extra }) as Job;
  const kind = (k: string, n = 0) => ({ t: `2026-01-01T00:00:0${n}Z`, kind: k, msg: k }) as SceneEventWire;

  test("a failed or cancelled job whose stream never ended gets a job.stopped at the time the job ended", () => {
    expect(endingOf(job("failed", { error: "Maestro stopped: boom" }), [kind("job.start"), kind("phase", 1)])).toMatchObject({ kind: "job.stopped", outcome: "failed", reason: "Maestro stopped: boom", t: "2026-01-01T00:09:00.000Z" });
    expect(endingOf(job("canceled"), [kind("job.start")])).toMatchObject({ kind: "job.stopped", outcome: "cancelled" });
    expect(endingOf(job("failed", { error: "A live edit cannot start." }), [])).toMatchObject({ kind: "job.stopped", reason: "A live edit cannot start." });
  });

  test("nothing is added while the job runs, once it succeeded, or when the stream already ends it", () => {
    expect(endingOf(job("running"), [kind("job.start")])).toBeNull();
    expect(endingOf(job("succeeded"), [kind("job.start"), kind("job.done", 1)])).toBeNull();
    expect(endingOf(job("failed"), [kind("job.start"), kind("job.stopped", 1)])).toBeNull();
    // A retry that has started and then failed has no ending of its own yet.
    expect(endingOf(job("failed"), [kind("job.start"), kind("job.stopped", 1), kind("job.start", 2)])).not.toBeNull();
  });
});
