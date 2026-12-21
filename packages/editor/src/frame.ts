// The frame a cut is rendered into, and how each clip's picture is brought into it.
import type { Frame, ProjectState } from './types.ts';

// The pack's frame when it names one (ugc-vertical: 1080x1920), else the input's canvas, else the first asset's picture.
// The pack wins over a bundle's canvas: choosing a style is choosing its shape, and a Montage bundle is already 1080x1920.
export function frameOf(s: Pick<ProjectState, 'stylePack' | 'media' | 'output'>): Frame {
  const f = s.stylePack.frame ?? s.output ?? s.media!;
  return { width: f.width, height: f.height };
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

// One clip's picture scaled to the frame, as ffmpeg filters.
//   Without a pack frame: shrunk to fit and padded, as the editor always did.
//   With one: cropped to the frame's shape and then scaled ("cover"), so nothing is padded. The crop is as wide as the
//   frame's shape allows, centred at `focusX` across the picture and kept inside it, and centred vertically.
// ffmpeg works the crop out from the picture's own size, so one cut can mix assets of different sizes.
export function fitFilter(frame: Frame, cover: boolean, focusX?: number): string {
  const { width: w, height: h } = frame;
  if (!cover) return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
  const x = focusX !== undefined && Number.isFinite(focusX) ? clamp01(focusX) : 0.5;
  // Even sizes keep the chroma planes whole; the crop is in quotes so its commas are not read as filter separators.
  return `crop=w='2*trunc(min(iw,ih*${w}/${h})/2)':h='2*trunc(min(ih,iw*${h}/${w})/2)':x='min(max(${+x.toFixed(4)}*iw-ow/2,0),iw-ow)':y='(ih-oh)/2',scale=${w}:${h},setsar=1`;
}
