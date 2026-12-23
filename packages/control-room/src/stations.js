import { HANDOFF } from './choreo.js';
// Keep HUD numbers tied to the job. Rework can revisit any station.
export const stations = [
  ['archivist','Source','ingest'],
  ['storyEditor','Story','story'],
  ['cutter','Cut','cut'],
  ['captioner','Captions','captions'],
  ['critic','Review','critique'],
];

const count = (n, label) => n == null ? '—' : n + ' ' + label + (n === 1 ? '' : 's');

export const scoreLabel = score => score == null ? 'not reviewed' : 'score ' + score;

export function stationStatus(s) {
  const tickets = Object.values(s.tickets);
  const last = s.handoffs.at(-1);
  const details = [
    s.t0 == null ? '—' : s.duration.toFixed(1) + ' s',
    count(s.marks.beat?.items.length, 'beat'),
    count(s.layout?.clips.length, 'clip'),
    count(s.marks.caption?.items.length, 'cue'),
    s.score != null ? s.score + '/100' : s.doneAt != null ? scoreLabel(s.score) : count(tickets.length || null, 'ticket'),
  ];
  return stations.map(([actor,label,phase],i) => {
    const bot = s.bots[actor];
    const receiving = last?.to === actor && s.now >= last.t && s.now-last.t < HANDOFF.depart;
    const status = s.endAt != null ? 'idle' : bot.state !== 'idle' ? bot.state
      : receiving ? 'receiving' : s.phase === phase ? 'current' : 'idle';
    return {actor,label,status,detail:details[i]};
  });
}
