// Cutter: paper edit + silences + pacing rules -> EDL. The LLM proposes clips, deterministic code enforces the rules.
import { reelClips, splitRange } from './reel.ts';
import { describeTickets, fmt } from './timeline.ts';
import { log } from './state.ts';
import type { Agent, Clip, MediaIndex, StylePack } from './types.ts';

const schema = {
  title: 'edl', type: 'object', required: ['reason', 'clips'],
  properties: {
    reason: { type: 'string', description: 'One sentence on what this cut does.' },
    clips: {
      type: 'array',
      items: { type: 'object', required: ['srcIn', 'srcOut'], properties: { srcIn: { type: 'number' }, srcOut: { type: 'number' } } },
    },
  },
};

const MIN_CLIP = 0.1;

// Split clips at silences longer than maxPause, keeping a short breath on each side. Returns the clips and the removed ranges.
export function tighten(clips: { srcIn: number; srcOut: number }[], silences: MediaIndex['silences'], maxPause: number, duration: number) {
  const pad = Math.min(0.15, maxPause / 4);
  const removed: { start: number; end: number }[] = [];
  const out: { srcIn: number; srcOut: number }[] = [];
  for (const c of clips) {
    let cur = Math.max(0, c.srcIn);
    const end = Math.min(duration, c.srcOut);
    for (const sil of silences) {
      if (sil.end - sil.start <= maxPause || sil.start < cur || sil.end > end) continue;
      const a = sil.start + pad;
      const b = sil.end - pad;
      if (b <= a) continue;
      out.push({ srcIn: cur, srcOut: a });
      removed.push({ start: a, end: b });
      cur = b;
    }
    out.push({ srcIn: cur, srcOut: end });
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

export const cutter: Agent = {
  async run(s, llm, tickets) {
    const media = s.media!;
    const pacing: StylePack['pacing'] = s.stylePack.pacing;
    const rework = tickets.length ? `\n\nRework tickets you must address:\n${describeTickets(s.edls.at(-1), s.stylePack.rubric, tickets, media.reel)}\n\nPrevious EDL:\n${JSON.stringify(reelClips(media.reel, s.edls.at(-1)?.clips ?? []))}` : '';
    const raw = await llm({
      model: 'claude-sonnet-5-5',
      system: 'You are the Cutter of a video studio. You turn a paper edit into a clip list in source time, played in order. Tighten pacing, drop dead air and filler words, and keep every clip edge on a word boundary.',
      prompt: `Paper edit:\n${JSON.stringify(s.paperEdit)}\n\nSilences (source seconds): ${JSON.stringify(media.silences.map((x) => [+x.start.toFixed(2), +x.end.toFixed(2)]))}\nFiller words: ${JSON.stringify(media.words.filter((w) => w.filler).map((w) => [w.text, +w.start.toFixed(2), +w.end.toFixed(2)]))}\nPacing: no pause longer than ${pacing.maxPause} s; target length ${pacing.targetLength.join('-')} s; hook within ${pacing.hookMax} s.\nSource duration ${media.duration.toFixed(1)} s.${rework}`,
      schema,
    }) as { reason: string; clips: { srcIn: number; srcOut: number }[] };
    const { clips, removed } = tighten(raw.clips, media.silences, pacing.maxPause, media.duration);
    // The model and `tighten` speak reel time; a clip that crosses from one asset into the next becomes two clips.
    const edlClips = clips.flatMap((c) => splitRange(media.reel, c.srcIn, c.srcOut)).filter((c) => c.srcOut - c.srcIn >= MIN_CLIP)
      .map((c, i) => ({ id: `c${i + 1}`, ...c }));
    validate(edlClips, Object.fromEntries(media.reel.map((r) => [r.assetId, r.duration])));
    const edl = { version: s.edls.length + 1, clips: edlClips, author: 'cutter' as const, reason: raw.reason };
    const length = edlClips.reduce((n, c) => n + c.srcOut - c.srcIn, 0);
    if (removed.length) {
      const secs = removed.reduce((n, r) => n + r.end - r.start, 0);
      const where = removed.slice(0, 3).map((r) => `${fmt(r.start)}-${fmt(r.end)}`).join(', ');
      log(s, 'cutter', `Cutter removed ${secs.toFixed(1)} s of silence in ${removed.length} places (source ${where}${removed.length > 3 ? ', ...' : ''}).`);
    }
    log(s, 'cutter', `Cutter built EDL v${edl.version}: ${edlClips.length} clips, ${length.toFixed(1)} s. ${raw.reason}`);
    return { edls: [...s.edls, edl] };
  },
};
