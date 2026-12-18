import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportCues, readCues, toSrt } from "./cues.ts";

describe("caption cues", () => {
  test("come from the timeline and export as SRT and JSON beside the master", () => {
    const dir = mkdtempSync(join(tmpdir(), "cues-"));
    mkdirSync(join(dir, "edit", "work"), { recursive: true });
    mkdirSync(join(dir, "final"));
    const captions = [
      { start: 0.25, end: 1.5, clip: "c1", words: [{ text: "Meet" }, { text: "Concierto" }] },
      { start: 3661.0049, end: 3662, clip: "c2", words: [{ text: "Done" }] },
    ];
    writeFileSync(join(dir, "edit", "work", "timeline.json"), JSON.stringify({ captions }));

    expect(readCues(dir)).toEqual([
      { start_s: 0.25, end_s: 1.5, text: "Meet Concierto", clip: "c1" },
      { start_s: 3661.0049, end_s: 3662, text: "Done", clip: "c2" },
    ]);
    expect(exportCues(dir)).toBe(2);
    expect(readFileSync(join(dir, "final", "captions.srt"), "utf8")).toBe("1\n00:00:00,250 --> 00:00:01,500\nMeet Concierto\n\n2\n01:01:01,005 --> 01:01:02,000\nDone\n");
    expect(JSON.parse(readFileSync(join(dir, "final", "captions.json"), "utf8"))).toHaveLength(2);
  });

  test("an empty timeline gives an empty track", () => {
    expect(toSrt([])).toBe("");
  });
});
