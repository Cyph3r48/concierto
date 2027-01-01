// Cutter: paper edit + silences + pacing rules -> EDL. The LLM proposes clips, deterministic code enforces the rules.
import { focusOf, speakerChanges } from './focus.ts';
import { reelClips, splitRange, toReel } from './reel.ts';
import type { AssetRange } from './reel.ts';
import { describeTickets, fmt } from './timeline.ts';
import { log } from './state.ts';
import type { Agent, Clip, MediaIndex, ProjectState, StylePack } from './types.ts';

const FOCUS = { type: 'number', description: 'Only to fix a framing ticket: where the vertical crop is centred on this clip, 0 at the left edge of the picture and 1 at the right. Leave it out and the crop keeps its position.' };

// A pack with a frame crops the footage to it, so the Cutter may also move a clip's crop.
const schema = (reframe: boolean) => ({
  title: 'edl', type: 'object', required: ['reason', 'clips'],
  properties: {
    reason: { type: 'string', description: 'One sentence on what this cut does.' },
    clips: {
      type: 'array',
      items: { type: 'object', required: ['srcIn', 'srcOut'], properties: { srcIn: { type: 'number' }, srcOut: { type: 'number' }, ...(reframe ? { focusX: FOCUS } : {}) } },
    },
  },
});

const MIN_CLIP = 0.1;

// Split clips at silences longer than maxPause, keeping a short breath on each side. Returns the clips and the removed ranges.
// Each piece keeps the `focusX` of the clip it came from.
export function tighten<C extends { srcIn: number; srcOut: number; focusX?: number }>(clips: C[], silences: MediaIndex['silences'], maxPause: number, duration: number) {
  const pad = Math.min(0.15, maxPause / 4);
  const removed: { start: number; end: number }[] = [];
  const out: C[] = [];
  for (const c of clips) {
    let cur = Math.max(0, c.srcIn);
    const end = Math.min(duration, c.srcOut);
    for (const sil of silences) {
      if (sil.end - sil.start <= maxPause || sil.start < cur || sil.end > end) continue;
      const a = sil.start + pad;
      const b = sil.end - pad;
      if (b <= a) continue;
      out.push({ ...c, srcIn: cur, srcOut: a });
      removed.push({ start: a, end: b });
      cur = b;
    }
    out.push({ ...c, srcIn: cur, srcOut: end });
  }
  return { clips: out.filter((c) => c.srcOut - c.srcIn >= MIN_CLIP), removed };
}

// Every clip must name a known asset and lie inside it. `durations` maps asset id to its length.
export function validate(clips: Clip[], durations: Record<string, number>): void {
  if (!clips.length) throw new Error('Cutter produced an empty EDL');
  for (const c of clips) {
    const duration = durations[c.assetId];
    if (duration === undefined) throw new Error(`Cutter produced clip ${c.id} for unknown asset "${c.assetId}"`);
    if (!(c.srcIn >= 0 && c.srcIn < c.srcOut && c.srcOut <= duration + 1e-6)) {
      throw new Error(`Cutter produced an invalid clip ${c.id}: ${c.srcIn}-${c.srcOut} (asset ${c.assetId}, duration ${duration})`);
    }
  }
}

// Where a clip's crop is centred: the model's value when it gave a usable one, else where the cut being replaced had it
// (so a fix survives the next round), else where the Archivist found the speaker. undefined leaves the crop in the centre.
function focusFor(s: ProjectState, c: AssetRange, given?: number): number | undefined {
  if (given !== undefined && Number.isFinite(given) && given >= 0 && given <= 1) return given;
  const mid = (c.srcIn + c.srcOut) / 2;
  const before = s.edls.at(-1)?.clips.find((p) => p.assetId === c.assetId && p.focusX !== undefined && mid >= p.srcIn && mid < p.srcOut)?.focusX;
  const reel = s.media!.reel;
  return before ?? focusOf(s.media!, toReel(reel, c.assetId, c.srcIn), toReel(reel, c.assetId, c.srcOut));
}

export const cutter: Agent = {
  async run(s, llm, tickets) {
    const media = s.media!;
    const pacing: StylePack['pacing'] = s.stylePack.pacing;
    const frame = s.stylePack.frame;
    const last = s.edls.at(-1);
    const previous = reelClips(media.reel, last?.clips ?? []).map((c, i) => (last!.clips[i].focusX === undefined ? c : { ...c, focusX: last!.clips[i].focusX }));
    const rework = tickets.length ? `\n\nRework tickets you must address:\n${describeTickets(last, s.stylePack.rubric, tickets, media.reel)}\n\nPrevious EDL:\n${JSON.stringify(previous)}` : '';
    const shown = (media.height * (frame?.width ?? 1)) / (frame?.height ?? 1) / media.width;   // the share of the footage's width the crop shows
    const crop = frame ? `\nThe picture is cropped to ${frame.width}x${frame.height} around the speaker, and the crop shows about ${Math.round(shown * 100)}% of the footage's width, so moving it by a quarter of the frame's width changes focusX by about ${(shown / 4).toFixed(2)}. Each clip's crop is already placed. Set focusX on a clip only to fix a ticket that says the speaker is cut off or out of position in the frame: give the corrected value for every clip in that ticket's time span, moving the crop toward the side the speaker is cut off on.` : '';
    const raw = await llm({
      role: 'cutter',
      system: 'You are the Cutter of a video studio. You turn a paper edit into a clip list in source time, played in order. Tighten pacing, drop dead air and filler words, and keep every clip edge on a word boundary.',
      prompt: `Paper edit:\n${JSON.stringify(s.paperEdit)}\n\nSilences (source seconds): ${JSON.stringify(media.silences.map((x) => [+x.start.toFixed(2), +x.end.toFixed(2)]))}\nFiller words: ${JSON.stringify(media.words.filter((w) => w.filler).map((w) => [w.text, +w.start.toFixed(2), +w.end.toFixed(2)]))}\nPacing: no pause longer than ${pacing.maxPause} s; target length ${pacing.targetLength.join('-')} s; hook within ${pacing.hookMax} s.\nSource duration ${media.duration.toFixed(1)} s.${crop}${rework}`,
      schema: schema(!!frame),
    }) as { reason: string; clips: { srcIn: number; srcOut: number; focusX?: number }[] };
    const { clips, removed } = tighten(raw.clips, media.silences, pacing.maxPause, media.duration);
    // The model and `tighten` speak reel time; a clip that crosses from one asset into the next becomes two clips.
    // So does one in which the speaker changes place, unless the model placed the crop itself.
    const placed = clips.flatMap((c) => {
      const at = frame && c.focusX === undefined ? speakerChanges(media, c.srcIn, c.srcOut) : [];
      return [c.srcIn, ...at].map((srcIn, i) => ({ ...c, srcIn, srcOut: at[i] ?? c.srcOut }));
    });
    const edlClips: Clip[] = placed.flatMap((c) => splitRange(media.reel, c.srcIn, c.srcOut).map((r) => ({ ...r, focusX: c.focusX }))).filter((c) => c.srcOut - c.srcIn >= MIN_CLIP)
      .map(({ focusX, ...c }, i) => {
        const x = frame ? focusFor(s, c, focusX) : undefined;
        return { id: `c${i + 1}`, ...c, ...(x === undefined ? {} : { focusX: x }) };
      });
    validate(edlClips, Object.fromEntries(media.reel.map((r) => [r.assetId, r.duration])));
    const edl = { version: s.edls.length + 1, clips: edlClips, author: 'cutter' as const, reason: raw.reason };
    const length = edlClips.reduce((n, c) => n + c.srcOut - c.srcIn, 0);
    if (removed.length) {
      const secs = removed.reduce((n, r) => n + r.end - r.start, 0);
      const where = removed.slice(0, 3).map((r) => `${fmt(r.start)}-${fmt(r.end)}`).join(', ');
      log(s, 'cutter', `Cutter removed ${secs.toFixed(1)} s of silence in ${removed.length} places (source ${where}${removed.length > 3 ? ', ...' : ''}).`);
    }
    const framed = edlClips.filter((c) => c.focusX !== undefined).length;
    log(s, 'cutter', `Cutter built EDL v${edl.version}: ${edlClips.length} clips, ${length.toFixed(1)} s. ${raw.reason}${frame ? ` The crop follows the speaker on ${framed} of them.` : ''}`);
    return { edls: [...s.edls, edl] };
  },
};
