// Project state on disk, the patch merge, the event log, and the ticket state machine.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentName, Asset, Patch, ProjectState, SceneEvent, SceneEventBody, StylePack, Ticket } from './types.ts';

export const MAX_ROUNDS = 3;
export const MAX_PASSES = 4;

const statePath = (dir: string) => join(dir, 'state.json');

export function newState(dir: string, assets: Asset[], brief: string, stylePack: StylePack): ProjectState {
  return { dir, assets, brief, stylePack, layers: [], edls: [], renders: [], reviews: [], tickets: [] };
}

export function loadState(dir: string): ProjectState | undefined {
  if (!existsSync(statePath(dir))) return undefined;
  return JSON.parse(readFileSync(statePath(dir), 'utf8'));
}

// Write-then-rename so a crash never leaves a half-written state.json.
export function saveState(s: ProjectState): void {
  mkdirSync(s.dir, { recursive: true });
  const tmp = statePath(s.dir) + '.tmp';
  writeFileSync(tmp, JSON.stringify(s, null, 2));
  renameSync(tmp, statePath(s.dir));
}

// The EDL list is append-only: a patch must carry the existing versions untouched, followed by new ones.
export function applyPatch(s: ProjectState, patch: Patch): void {
  if (patch.edls) {
    const old = s.edls;
    const keep = patch.edls.slice(0, old.length);
    if (patch.edls.length < old.length || JSON.stringify(keep) !== JSON.stringify(old)) {
      throw new Error('EDL history is append-only: patch rewrites or drops an existing version');
    }
    patch.edls.slice(old.length).forEach((e, i) => {
      if (e.version !== old.length + i + 1) throw new Error(`EDL version ${e.version} out of sequence`);
    });
  }
  Object.assign(s, patch);
}

// The event log is one JSON object per line in <project dir>/events.ndjson, append-only across resumed runs.
// Nothing else holds events: ProjectState carries none.
export const eventsPath = (dir: string) => join(dir, 'events.ndjson');
export const PROJECT_NAME = /^[A-Za-z0-9_-]+$/;

export type EventSink = (dir: string, e: SceneEvent) => void;

export const fileSink: EventSink = (dir, e) => {
  mkdirSync(dir, { recursive: true });
  appendFileSync(eventsPath(dir), JSON.stringify(e) + '\n');
  if (e.kind === 'note') console.log(`[${e.agent}] ${e.msg}`);
};

let sink: EventSink = fileSink;
export function setEventSink(fn: EventSink): EventSink { const prev = sink; sink = fn; return prev; }

export function emit(s: Pick<ProjectState, 'dir'>, body: SceneEventBody): SceneEvent {
  const e = { t: new Date().toISOString(), ...body } as SceneEvent;
  if (s.dir) sink(s.dir, e);   // a state with no folder (the model probe) keeps no events
  return e;
}

export function readEvents(dir: string): SceneEvent[] {
  if (!existsSync(eventsPath(dir))) return [];
  return readFileSync(eventsPath(dir), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

// Agents report free text through this; it is the `note` event.
export function log(s: ProjectState, agent: Extract<SceneEvent, { kind: 'note' }>['agent'], msg: string): void {
  emit(s, { kind: 'note', agent, msg });
}

export interface Raised { rubricRef: string; agent: Ticket['agent']; tl: [number, number]; note: string }

// open -> fixed (no longer raised) | escalated (raised again after MAX_ROUNDS reworks). New findings open at round 0.
export function nextTickets(existing: Ticket[], raised: Raised[]): Ticket[] {
  const unmatched = [...raised];
  const out = existing.map((t): Ticket => {
    if (t.status !== 'open') return t;
    const i = unmatched.findIndex((r) => r.rubricRef === t.rubricRef);
    if (i < 0) return { ...t, status: 'fixed' };
    const [r] = unmatched.splice(i, 1);
    return { ...t, tl: r.tl, note: r.note, status: t.round >= MAX_ROUNDS ? 'escalated' : 'open' };
  });
  // An escalated line waits for the human; the Critic raising it again must not restart its rounds.
  const escalated = new Set(existing.filter((t) => t.status === 'escalated').map((t) => t.rubricRef));
  for (const r of unmatched.filter((r) => !escalated.has(r.rubricRef))) {
    out.push({ id: `t${out.length + 1}`, agent: r.agent, tl: r.tl, rubricRef: r.rubricRef, note: r.note, round: 0, status: 'open' });
  }
  return out;
}

export function handOff(tickets: Ticket[], agent: AgentName): Ticket[] {
  return tickets.map((t) => (t.status === 'open' && t.agent === agent ? { ...t, round: t.round + 1 } : t));
}
