// Pure time mapping between asset time and cut-timeline time, plus caption cue mapping and ASS output.
// Nothing else converts between those two bases. Reel time (src/reel.ts) is the third axis, for the agents' prompts.
import { fromReel, toReel } from './reel.ts';
import type { Reel } from './reel.ts';
import type { CaptionCue, EDL, RubricLine, StylePack, Ticket, Word } from './types.ts';

const MIN_CUE = 0.05;

export interface TlCue { start: number; end: number; text: string; emphasis: string[] }
export interface TlWord { text: string; start: number; end: number }

function offsets(edl: EDL): number[] {
  let at = 0;
  return edl.clips.map((c) => { const o = at; at += c.srcOut - c.srcIn; return o; });
}

export function tlDuration(edl: { clips: { srcIn: number; srcOut: number }[] }): number {
  return edl.clips.reduce((n, c) => n + (c.srcOut - c.srcIn), 0);
}

// Asset time to timeline time. undefined when t falls in a part of the asset that was cut.
export function srcToTl(edl: EDL, assetId: string, t: number): number | undefined {
  const offs = offsets(edl);
  const last = edl.clips.length - 1;
  for (let i = 0; i <= last; i++) {
    const c = edl.clips[i];
    if (c.assetId === assetId && t >= c.srcIn && (t < c.srcOut || (i === last && t === c.srcOut))) return offs[i] + (t - c.srcIn);
  }
  return undefined;
}

export function tlToSrc(edl: EDL, t: number): { assetId: string; t: number } | undefined {
  const offs = offsets(edl);
  const last = edl.clips.length - 1;
  for (let i = 0; i <= last; i++) {
    const c = edl.clips[i];
    const len = c.srcOut - c.srcIn;
    if (t >= offs[i] && (t < offs[i] + len || (i === last && t === offs[i] + len))) return { assetId: c.assetId, t: c.srcIn + (t - offs[i]) };
  }
  return undefined;
}

// A cue wholly outside the cut is dropped. A cue crossing a cut keeps its longest piece, clipped to that clip.
export function mapCues(edl: EDL, cues: CaptionCue[]): TlCue[] {
  const offs = offsets(edl);
  const out: TlCue[] = [];
  for (const q of cues) {
    let best: { i: number; a: number; b: number } | undefined;
    edl.clips.forEach((c, i) => {
      if (c.assetId !== q.assetId) return;
      const a = Math.max(q.srcStart, c.srcIn);
      const b = Math.min(q.srcEnd, c.srcOut);
      if (b - a >= MIN_CUE && (!best || b - a > best.b - best.a)) best = { i, a, b };
    });
    if (!best) continue;
    const c = edl.clips[best.i];
    out.push({
      start: offs[best.i] + best.a - c.srcIn,
      end: offs[best.i] + best.b - c.srcIn,
      text: q.text,
      emphasis: q.emphasis,
    });
  }
  return out.sort((x, y) => x.start - y.start);
}

// Words (reel time) that fall inside the cut, in timeline time.
export function cutWords(edl: EDL, reel: Reel, words: Word[]): TlWord[] {
  const out: TlWord[] = [];
  for (const w of words) {
    const mid = (w.start + w.end) / 2;
    const at = fromReel(reel, mid);
    const m = at && srcToTl(edl, at.assetId, at.t);
    if (m === undefined) continue;
    out.push({ text: w.text, start: m - (mid - w.start), end: m + (w.end - mid) });
  }
  return out;
}

export function fmt(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}

export function describeTickets(edl: EDL | undefined, rubric: RubricLine[], tickets: Ticket[], reel: Reel): string {
  return tickets.map((t) => {
    const line = rubric.find((r) => r.id === t.rubricRef);
    const src = edl ? [tlToSrc(edl, t.tl[0]), tlToSrc(edl, t.tl[1])] : [];
    const where = src[0] && src[1] ? ` (source ${toReel(reel, src[0].assetId, src[0].t).toFixed(2)}s-${toReel(reel, src[1].assetId, src[1].t).toFixed(2)}s)` : '';
    return `- [${t.rubricRef}] "${line?.text ?? '?'}" at timeline ${fmt(t.tl[0])}-${fmt(t.tl[1])}${where}, attempt ${t.round + 1}: ${t.note}`;
  }).join('\n');
}

const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

// "#RRGGBB" -> ASS "&HBBGGRR&"
function assColor(hex: string): string {
  const h = hex.replace('#', '').padStart(6, '0');
  return `&H${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}&`.toUpperCase();
}

function assTime(t: number): string {
  const cs = Math.round(t * 100);
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

const escapeAss = (s: string) => s.replace(/\\/g, '').replace(/[{}]/g, '');

// size in the pack is for a 1080-line frame; it scales with the output height.
export function toAss(cues: TlCue[], style: StylePack['captions'], size: { width: number; height: number }): string {
  const k = size.height / 1080;
  const fs = Math.round(style.size * k);
  const align = style.position === 'center' ? 5 : 2;
  const marginV = style.position === 'center' ? 0 : Math.round(size.height * (style.safeArea?.bottom ?? 0.1));
  const marginH = Math.round(size.width * (style.safeArea?.side ?? 0.05));
  const head = [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${size.width}`, `PlayResY: ${size.height}`, 'WrapStyle: 0', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${style.font},${fs},${assColor(style.color)},${assColor(style.color)},&H00000000&,&H80000000&,-1,0,0,0,100,100,0,0,1,${(2 * k).toFixed(1)},0,${align},${marginH},${marginH},${marginV},1`,
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const emph = assColor(style.emphasisColor);
  const base = assColor(style.color);
  const lines = cues.map((q) => {
    const set = new Set(q.emphasis.map(norm));
    const text = q.text.split(/\s+/).filter(Boolean)
      .map((w) => (set.has(norm(w)) ? `{\\c${emph}}${escapeAss(w)}{\\c${base}}` : escapeAss(w))).join(' ');
    return `Dialogue: 0,${assTime(q.start)},${assTime(q.end)},Default,,0,0,0,,${text}`;
  });
  return [...head, ...lines, ''].join('\n');
}
