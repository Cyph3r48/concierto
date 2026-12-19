/** Types for the pure half of the Control Room (no three.js): the reducer and its state. */
export const AGENTS: readonly string[];
export const ACTORS: readonly string[];

export interface ModelState {
  now: number;
  phase: string | null;
  doneAt: number | null;
  score: number | null;
  intensity: number;
  bots: Record<string, { state: string; task: string | null }>;
  [field: string]: unknown;
}

export function createState(): ModelState;
/** One SceneEvent, as events.ndjson has it. */
export function reduce(state: ModelState, event: { t: string; kind: string; msg: string; [field: string]: unknown }): void;
export function tick(state: ModelState, dt: number): void;
