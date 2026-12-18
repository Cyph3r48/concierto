// Turns what an agent's patch changed into scene events. Pure: the director decides when to emit them.
// Time mapping stays in timeline.ts.
import { reelClips } from './reel.ts';
import { fmt, mapCues, tlDuration } from './timeline.ts';
import type { Actor, AgentName, EDL, Patch, ProjectState, SceneEventBody, Span } from './types.ts';

const NAMES: Record<Actor, string> = {
  director: 'Director', archivist: 'Archivist', storyEditor: 'Story Editor', cutter: 'Cutter', captioner: 'Captioner', critic: 'Critic',
};
export const label = (a: Actor) => NAMES[a];

const range = (s: Span) => `${fmt(s.range[0])}-${fmt(s.range[1])}`;
const tl = (a: number, b: number): Span => ({ time: 'tl', range: [a, b] });

// Clip start offsets on the cut timeline, skipping the first (which is 0).
function boundaries(edl: EDL): number[] {
  const out: number[] = [];
  let at = 0;
  for (const c of edl.clips.slice(0, -1)) { at += c.srcOut - c.srcIn; out.push(at); }
  return out;
}

// Each agent run re-announces the whole of what it made: all beats, all cut points, all caption cues.
// A consumer replaces that agent's earlier marks of the same kind when a run of the agent ends.
export function patchEvents(agent: AgentName, before: ProjectState, patch: Patch): SceneEventBody[] {
  const out: SceneEventBody[] = [];

  for (const b of patch.paperEdit?.beats ?? []) {
    const span: Span = { time: 'src', range: [b.srcIn, b.srcOut] };
    out.push({ kind: 'mark', agent, mark: 'beat', span, label: b.label, msg: `${label(agent)} marks the beat "${b.label}" at ${range(span)} of the source.` });
  }

  for (const edl of (patch.edls ?? before.edls).slice(before.edls.length)) {
    out.push({ kind: 'edl', version: edl.version, clips: reelClips(before.media!.reel, edl.clips),
      msg: `Cut v${edl.version} has ${edl.clips.length} clips and runs ${tlDuration(edl).toFixed(1)} s.` });
    for (const at of boundaries(edl)) {
      out.push({ kind: 'mark', agent, mark: 'cut', span: tl(at, at), msg: `${label(agent)} cuts at ${fmt(at)}.` });
    }
  }

  const edl = (patch.edls ?? before.edls).at(-1);
  if (patch.captions && edl) {
    for (const q of mapCues(edl, patch.captions)) {
      out.push({ kind: 'mark', agent, mark: 'caption', span: tl(q.start, q.end), label: q.text, msg: `${label(agent)} captions "${q.text}" at ${fmt(q.start)}.` });
    }
  }

  if (patch.reviews && patch.tickets) {
    const render = before.renders.at(-1);
    const reviewed = before.edls.find((e) => e.version === render?.edlVersion) ?? before.edls.at(-1);
    const changed = patch.tickets.filter((t) => before.tickets.find((b) => b.id === t.id)?.status !== t.status);
    if (reviewed) {
      const whole = tl(0, tlDuration(reviewed));
      out.push({ kind: 'agent.focus', agent, span: whole, msg: `Critic reviews the whole cut, ${range(whole)}.` });
    }
    for (const t of patch.tickets.filter((t) => t.status === 'open' || (changed.includes(t) && t.status === 'escalated'))) {
      out.push({ kind: 'agent.focus', agent, span: tl(...t.tl), msg: `Critic looks closer at ${range(tl(...t.tl))}.` });
    }
    for (const t of changed) {
      out.push({ kind: 'ticket', ticket: t, msg: `Ticket ${t.id} (${t.rubricRef}) for the ${label(t.agent)} is ${t.status}: ${t.note}` });
    }
    for (const t of changed.filter((t) => t.status === 'escalated')) {
      out.push({ kind: 'agent.state', agent: t.agent, state: 'blocked', msg: `${label(t.agent)} is blocked on ticket ${t.id} and needs you.` });
    }
  }
  return out;
}
