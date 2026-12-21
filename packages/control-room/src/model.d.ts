/** Types for the pure half of the Control Room (no three.js): the reducer and its state. */
export const AGENTS: readonly string[];
export const ACTORS: readonly string[];

export interface ModelState {
  now: number;
  /** What the HUD shows: follows `now` until the job ends, then holds the moment it ended. */
  clock: number;
  phase: string | null;
  doneAt: number | null;
  /** Set when the job failed or was cancelled instead of finishing. */
  stopped: { outcome: string; reason: string } | null;
  /** Job seconds at which the job ended, either way. */
  endAt: number | null;
  score: number | null;
  /** Why the job finished early, when it did. */
  note: string | null;
  intensity: number;
  bots: Record<string, { state: string; task: string | null }>;
  [field: string]: unknown;
}

export function createState(): ModelState;
/** One SceneEvent, as events.ndjson has it. */
export function reduce(state: ModelState, event: { t: string; kind: string; msg: string; [field: string]: unknown }): void;
export function tick(state: ModelState, dt: number): void;
