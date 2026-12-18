// The reel: every asset laid end to end on one axis, so the agents can keep reading "source time" as a single line.
// The Story Editor, Cutter, Captioner and Critic see words, silences and beats in reel time. Everything that is
// saved (EDL clips, caption cues) is asset time: seconds inside one named asset. Only this file crosses between the two.
import type { Clip, ReelSlot } from './types.ts';

export type Reel = ReelSlot[];
export interface AssetPoint { assetId: string; t: number }
export interface AssetRange { assetId: string; srcIn: number; srcOut: number }

export function buildReel(parts: { assetId: string; duration: number }[]): Reel {
  let offset = 0;
  return parts.map((p) => { const slot = { assetId: p.assetId, offset, duration: p.duration }; offset += p.duration; return slot; });
}

export const reelDuration = (reel: Reel) => reel.reduce((n, s) => n + s.duration, 0);

const slotOf = (reel: Reel, assetId: string): ReelSlot => {
  const slot = reel.find((s) => s.assetId === assetId);
  if (!slot) throw new Error(`asset "${assetId}" is not on the reel`);
  return slot;
};

export const toReel = (reel: Reel, assetId: string, t: number) => slotOf(reel, assetId).offset + t;

// A boundary belongs to the asset that starts there; the very end of the reel belongs to the last asset.
export function fromReel(reel: Reel, t: number): AssetPoint | undefined {
  for (let i = 0; i < reel.length; i++) {
    const s = reel[i];
    if (t >= s.offset && (t < s.offset + s.duration || (i === reel.length - 1 && t === s.offset + s.duration))) return { assetId: s.assetId, t: t - s.offset };
  }
  return undefined;
}

// A reel range cut at asset borders. Each piece is in its asset's own time; empty pieces are dropped.
export function splitRange(reel: Reel, a: number, b: number): AssetRange[] {
  const out: AssetRange[] = [];
  for (const s of reel) {
    const from = Math.max(a, s.offset);
    const to = Math.min(b, s.offset + s.duration);
    if (to > from) out.push({ assetId: s.assetId, srcIn: from - s.offset, srcOut: to - s.offset });
  }
  return out;
}

// EDL clips as the agents and the Control Room read them: ids and reel-time edges, no asset.
export const reelClips = (reel: Reel, clips: Clip[]) => clips.map((c) => ({ id: c.id, srcIn: toReel(reel, c.assetId, c.srcIn), srcOut: toReel(reel, c.assetId, c.srcOut) }));
