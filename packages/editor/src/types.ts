// Phase 0 data model. Every agent reads ProjectState and returns a Patch; nothing else is shared.
// All times are seconds. "src" = time in the source file, "tl" = time on the cut timeline.

export type AgentName = 'archivist' | 'storyEditor' | 'cutter' | 'captioner' | 'critic';
export type ReworkAgent = Exclude<AgentName, 'archivist' | 'critic'>;

export interface Word { text: string; start: number; end: number; filler: boolean }

export interface MediaIndex {
  source: string;            // absolute path to the original
  duration: number; fps: number; width: number; height: number;
  words: Word[];             // src time, from ASR
  silences: { start: number; end: number }[];
  sceneCuts: number[];
}

export interface Beat { label: string; srcIn: number; srcOut: number; why: string }
export interface PaperEdit { hook: string; beats: Beat[] }

// The EDL is the source of truth for the cut. The timeline is clips[] played in order.
export interface Clip { id: string; srcIn: number; srcOut: number }
export interface EDL { version: number; clips: Clip[]; author: AgentName; reason: string }

// Captions live in src time so they survive re-cuts; render maps them to tl via the EDL.
export interface CaptionCue { srcStart: number; srcEnd: number; text: string; emphasis: string[] }

export interface RubricLine { id: string; text: string; owner: ReworkAgent }
export interface StylePack {
  name: string; version: string;
  pacing: { maxPause: number; targetLength: [number, number]; hookMax: number };
  captions: { font: string; size: number; color: string; emphasisColor: string; maxWords: number; position: 'bottom' | 'center' };
  audio: { lufs: number };
  rubric: RubricLine[];
  banned: string[];
}

export type TicketStatus = 'open' | 'fixed' | 'escalated';
export interface Ticket {
  id: string; agent: ReworkAgent; tl: [number, number]; rubricRef: string; note: string;
  round: number;             // rework attempts so far; at MAX_ROUNDS it escalates
  status: TicketStatus;
}

export interface Review { renderId: string; score: number; perRubric: Record<string, boolean>; summary: string }
export interface Render { id: string; kind: 'proxy' | 'final'; edlVersion: number; path: string }

// The scene event stream (docs/CONTROL_ROOM_SPEC.md). Every event carries wall time `t` and a plain-language `msg`.
// Spans before the first `edl` event are in src time. After it, a 'tl' span refers to the latest `edl` event.
export type Phase = 'ingest' | 'story' | 'cut' | 'captions' | 'critique' | 'rework' | 'final' | 'done';
export type Actor = AgentName | 'director';
export interface Span { time: 'src' | 'tl'; range: [number, number] }

export type SceneEvent = { t: string; msg: string } & (
  | { kind: 'job.start'; plan: { phase: Phase; agents: AgentName[] }[]; duration: number }   // duration: source seconds
  | { kind: 'phase'; phase: Phase }
  | { kind: 'agent.state'; agent: Actor; state: 'idle' | 'thinking' | 'working' | 'blocked' }
  | { kind: 'agent.focus'; agent: Actor; span: Span }
  | { kind: 'handoff'; from: Actor; to: AgentName; task: string }
  | { kind: 'mark'; agent: AgentName; mark: 'beat' | 'cut' | 'caption'; span: Span; label?: string }
  | { kind: 'edl'; version: number; clips: Clip[] }
  | { kind: 'ticket'; ticket: Ticket }
  | { kind: 'render'; render: 'proxy' | 'final'; progress: number }                          // 0..1
  | { kind: 'note'; agent: Actor | 'render' }
  | { kind: 'job.done'; score: number }
);
export type SceneKind = SceneEvent['kind'];
// Runtime list of every kind, keyed so that adding a union member without listing it here fails type-checking.
export const SCENE_KINDS: Record<SceneKind, true> = {
  'job.start': true, phase: true, 'agent.state': true, 'agent.focus': true, handoff: true, mark: true,
  edl: true, ticket: true, render: true, note: true, 'job.done': true,
};
export type SceneEventBody = SceneEvent extends infer E ? (E extends unknown ? Omit<E, 't'> : never) : never;

export interface ProjectState {
  dir: string; source: string; brief: string; stylePack: StylePack;
  media?: MediaIndex; paperEdit?: PaperEdit; edls: EDL[]; captions?: CaptionCue[];
  renders: Render[]; reviews: Review[]; tickets: Ticket[];
}

export type Patch = Partial<Omit<ProjectState, 'dir' | 'source' | 'brief' | 'stylePack'>>;

// The one LLM seam. Live = Anthropic SDK with a forced tool call; tests = scripted fake.
export interface LLMRequest {
  model: 'claude-opus-5-5' | 'claude-sonnet-5-5' | 'claude-haiku-5-5';
  system: string; prompt: string; images?: { path: string }[];
  schema: object;            // JSON schema of the single tool the model must call
}
export type LLM = (req: LLMRequest) => Promise<unknown>;

export interface Agent { run(s: ProjectState, llm: LLM, tickets: Ticket[]): Promise<Patch> }
