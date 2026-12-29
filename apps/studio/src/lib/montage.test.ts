import { expect, test } from "bun:test";
import type { Edit, MontageTimeline } from "./contract.ts";
import { previewTimeline } from "./montage.ts";

test("the preview shows the project's end text as it is now, not as it was built", () => {
  const built: MontageTimeline = { width: 1080, height: 1920, fps: 30, duration: 20, style: { font_px: 62, y_px: 1410, preset: "tiktok-native" }, clips: [], captions: [], overlays: [], end_text: { start: 1, text: "old", detail: "" } };
  const captions = { font_px: 62, y_px: 1410 } as Edit["captions"];
  const end = (saved?: Edit["end_text"]) => previewTimeline(built, captions, () => null, saved).end_text;
  expect(end({ text: "new", detail: "d", seconds: 8 })).toEqual({ start: 12, text: "new", detail: "d" });
  expect(end({ text: "new", detail: "", seconds: 60 })!.start).toBe(0);
  expect(end(undefined)).toBeUndefined();
});
