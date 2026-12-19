import type { ModelState } from "./model.js";

export interface BotPlan {
  pos: [number, number, number];
  mode: string;
  [field: string]: unknown;
}

/** Where every bot is and what it does at `now`: a pure function of the model's state. */
export function choreograph(state: ModelState, now?: number, layout?: unknown): { bots: Record<string, BotPlan>; revealAt: (set: unknown, mark: unknown) => number };
