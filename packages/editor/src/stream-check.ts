// Is this a valid scene event stream? The same rules the Control Room relies on (docs/CONTROL_ROOM_SPEC.md), as a function
// a test or a job can run over events.ndjson. Returns what is wrong, or [] when the stream is good.
import { tlDuration } from './timeline.ts';
import { SCENE_KINDS } from './types.ts';
import type { SceneEvent } from './types.ts';

export function streamProblems(events: SceneEvent[]): string[] {
  const bad: string[] = [];
  if (!events.length) return ['the stream is empty'];
  if (events[0].kind !== 'job.start') bad.push(`the stream starts with ${events[0].kind}, not job.start`);
  // A job ends once: job.done, or job.stopped when it failed or was cancelled (and then no result follows).
  const last = events.at(-1)!.kind;
  const stopped = last === 'job.stopped';
  if (last !== 'job.done' && !stopped) bad.push(`the stream ends with ${last}, not job.done or job.stopped`);
  if (events.filter((e) => e.kind === 'job.done' || e.kind === 'job.stopped').length !== 1) bad.push('the job must end exactly once, with job.done or job.stopped');

  let length: number | undefined;            // length of the latest edl event, in seconds
  const handed = new Set<string>();
  const renders: { kind: string; last: number }[] = [];
  events.forEach((e, i) => {
    const at = `event ${i} (${e.kind})`;
    if (!(e.kind in SCENE_KINDS)) return void bad.push(`${at}: unknown kind`);
    if (typeof e.msg !== 'string' || !e.msg) bad.push(`${at}: no message`);
    if (typeof e.t !== 'string' || Number.isNaN(Date.parse(e.t))) bad.push(`${at}: t is not a time`);
    switch (e.kind) {
      case 'job.start':
        if (!Array.isArray(e.plan) || !(e.duration > 0)) bad.push(`${at}: needs a plan and a positive duration`);
        break;
      case 'edl':
        if (!Array.isArray(e.clips) || !e.clips.length || e.clips.some((c) => !(c.srcIn >= 0 && c.srcIn < c.srcOut))) bad.push(`${at}: clips must be non-empty reel ranges`);
        else length = tlDuration(e);
        break;
      case 'mark': case 'agent.focus': {
        const [a, b] = e.span.range;
        if (!(a <= b)) bad.push(`${at}: span runs backwards`);
        if (e.span.time === 'tl' && (length === undefined || a < 0 || b > length + 1e-6)) bad.push(`${at}: a timeline span lies outside the latest cut`);
        break;
      }
      case 'handoff': handed.add(e.to); break;
      case 'agent.state':
        if (e.agent !== 'director') {
          if (e.state === 'working' && !handed.has(e.agent)) bad.push(`${at}: ${e.agent} works without a handoff`);
          if (e.state === 'idle') handed.delete(e.agent);
        }
        break;
      case 'render': {
        if (!(e.progress >= 0 && e.progress <= 1)) bad.push(`${at}: progress outside 0..1`);
        if (e.progress === 0) renders.push({ kind: e.render, last: 0 });
        const r = renders.at(-1);
        if (!r) bad.push(`${at}: render progress before it started`);
        else if (e.progress < r.last) bad.push(`${at}: render progress went down`);
        else r.last = e.progress;
        break;
      }
    }
  });
  if (!stopped && renders.some((r) => r.last !== 1)) bad.push('a render never reached 1');
  return bad;
}
