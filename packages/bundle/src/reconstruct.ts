/**
 * `reconstruct`: a valid bundle as editable tracks. Times stay in integer microseconds; the
 * editor converts to its own units at its boundary. Nothing is dropped silently: whatever the
 * bundle says it could not express comes through as `unsupported`.
 */
import { join } from "node:path";
import type { Bundle, CaptionCue, CaptionStyle, Micros, Rational, TrackKind } from "./types.ts";

export interface EditableItem {
  id: string;
  assetId: string;
  /** Absolute path of the media file inside the bundle folder. */
  file: string;
  srcIn: Micros;
  srcOut: Micros;
  /** Timeline start and end (`at + srcOut - srcIn`). */
  at: Micros;
  end: Micros;
  gainDb: number;
  fadeIn: Micros;
  fadeOut: Micros;
}

export interface EditableTrack {
  id: string;
  kind: TrackKind;
  /** 0 is the bottom of the stack. */
  layer: number;
  items: EditableItem[];
}

export interface EditableProject {
  projectId: string;
  revision: number;
  canvas: Bundle["canvas"];
  frameRate: Rational;
  /** End of the last item on any track. */
  duration: Micros;
  tracks: EditableTrack[];
  captions: { cues: CaptionCue[]; styles: Record<string, CaptionStyle> };
  reference: { file: string; duration: Micros; loudnessLufs: number | null };
  unsupported: string[];
}

export function reconstruct(bundle: Bundle, root: string): EditableProject {
  const assets = new Map(bundle.assets.map((a) => [a.id, a]));
  const tracks = bundle.tracks.map((t, layer): EditableTrack => ({
    id: t.id,
    kind: t.kind,
    layer,
    items: t.items.map((i) => ({
      id: i.id,
      assetId: i.assetId,
      file: join(root, assets.get(i.assetId)!.path),
      srcIn: i.srcIn,
      srcOut: i.srcOut,
      at: i.at,
      end: i.at + (i.srcOut - i.srcIn),
      gainDb: i.gainDb ?? 0,
      fadeIn: i.fadeIn ?? 0,
      fadeOut: i.fadeOut ?? 0,
    })),
  }));
  return {
    projectId: bundle.projectId,
    revision: bundle.revision,
    canvas: bundle.canvas,
    frameRate: bundle.frameRate,
    duration: Math.max(0, ...tracks.flatMap((t) => t.items.map((i) => i.end))),
    tracks,
    captions: { cues: bundle.captions.cues, styles: bundle.captions.styles },
    reference: { file: join(root, bundle.render.path), duration: bundle.render.duration, loudnessLufs: bundle.render.loudnessLufs ?? null },
    unsupported: [...bundle.unsupported],
  };
}
