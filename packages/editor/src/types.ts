// The data model. Every agent reads ProjectState and returns a Patch; nothing else is shared.
// All times are seconds. "src" = time in a source file, "tl" = time on the cut timeline.
//
// More than one source file (the multi-source shape):
//   Asset      one footage file, named by id. ProjectState.assets lists them in reel order.
//   asset time seconds inside one asset. Saved things use it: Clip and CaptionCue both name their asset.
//   reel time  the assets laid end to end. MediaIndex (words, silences, scene cuts) and the agents' prompts use it,
//              so the agents still see one "source" line. src/reel.ts is the only code that converts between them.
// With one asset the reel is that asset and the two times are equal.

export type AgentName = 'archivist' | 'storyEditor' | 'cutter' | 'captioner' | 'critic';
export type ReworkAgent = Exclude<AgentName, 'archivist' | 'critic'>;

export interface Word { text: string; start: number; end: number; filler: boolean }

// One footage file. `duration` is what the importer was told; the Archivist measures the real one.
// `words` is a transcript the importer already has, in asset time; the Archivist uses it instead of running ASR.
export interface Asset { id: string; path: string; duration: number; hasAudio: boolean; words?: Word[] }
// Where an asset sits on the reel: `offset` seconds from the start of the reel.
export interface ReelSlot { assetId: string; offset: number; duration: number }

export interface MediaIndex {
  reel: ReelSlot[];          // every indexed asset, in order, with the length the Archivist measured
  duration: number;          // reel length
  fps: number; width: number; height: number;   // of the first asset
  words: Word[];             // reel time, from ASR
  silences: { start: number; end: number }[];   // reel time
  sceneCuts: number[];       // reel time
  // Where the speaker is across the picture, one point per second of footage wider than the pack's frame (src/focus.ts).
  focus?: FocusPoint[];
}
// t: reel time; x: 0 at the picture's left edge, 1 at its right; face: the middle of a detected face, and not a guess from motion
export interface FocusPoint { t: number; x: number; face?: true }

export interface Beat { label: string; srcIn: number; srcOut: number; why: string }
export interface PaperEdit { hook: string; beats: Beat[] }

// The EDL is the source of truth for the cut. The timeline is clips[] played in order.
// focusX: where a wide picture is cropped to fit a narrower frame (a vertical pack), as a fraction of the picture's width,
// 0 at its left edge and 1 at its right. The crop is centred there. Absent means the centre.
export interface Clip { id: string; assetId: string; srcIn: number; srcOut: number; focusX?: number }   // srcIn/srcOut: asset time
// 'import' is the cut a bundle arrived with (EDL v1 of a bundle project). It is history, not an agent's output.
export interface EDL { version: number; clips: Clip[]; author: AgentName | 'import'; reason: string }

// Audio that is not the clips' own: music and other tracks a bundle carries. It passes through the edit untouched
// except for the clamp to the new length (src/layers.ts). Its files are not on the reel, so `assets` names them.
export interface LayerItem { assetId: string; srcIn: number; srcOut: number; at: number; gainDb: number; fadeIn: number; fadeOut: number }   // at: timeline time
export interface AudioLayer { id: string; assets: Asset[]; items: LayerItem[] }

// The frame the render targets, when the input says so (a bundle's canvas). Without it the first asset's frame is used.
export interface Output { width: number; height: number; frameRate: { num: number; den: number } }
// What a bundle project must hand back in its result bundle.
export interface Origin { projectId: string; revision: number; timeline: number; unsupported: string[] }   // timeline: length of the incoming cut, seconds

// Captions live in src time so they survive re-cuts; render maps them to tl via the EDL.
export interface CaptionCue { assetId: string; srcStart: number; srcEnd: number; text: string; emphasis: string[] }   // asset time

export interface RubricLine { id: string; text: string; owner: ReworkAgent }
// The shape a pack's video has. A pack that names one gets it from any footage: the picture is cropped to fill it.
// A pack without one renders in the input's own frame, letterboxed (src/frame.ts).
export interface Frame { width: number; height: number }
export interface StylePack {
  name: string; version: string;
  frame?: Frame;
  pacing: { maxPause: number; targetLength: [number, number]; hookMax: number };
  captions: {
    font: string; size: number; color: string; emphasisColor: string; maxWords: number; position: 'bottom' | 'center';
    // Where text may not go, as fractions of the frame (a phone's own UI sits there). `bottom` sets the bottom margin
    // and `side` both side margins. Without it the margins are 10% at the bottom and 5% at each side.
    safeArea?: { top: number; bottom: number; side: number };
  };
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
// A clip as the stream shows it: reel-time edges and no asset, so the Control Room reads one source line.
export type SceneClip = Omit<Clip, 'assetId'>;
export interface Span { time: 'src' | 'tl'; range: [number, number] }

export type SceneEvent = { t: string; msg: string } & (
  | { kind: 'job.start'; plan: { phase: Phase; agents: AgentName[] }[]; duration: number }   // duration: source seconds
  | { kind: 'phase'; phase: Phase }
  | { kind: 'agent.state'; agent: Actor; state: 'idle' | 'thinking' | 'working' | 'blocked' }
  | { kind: 'agent.focus'; agent: Actor; span: Span }
  | { kind: 'handoff'; from: Actor; to: AgentName; task: string }
  | { kind: 'mark'; agent: AgentName; mark: 'beat' | 'cut' | 'caption'; span: Span; label?: string }
  | { kind: 'edl'; version: number; clips: SceneClip[] }
  | { kind: 'ticket'; ticket: Ticket }
  | { kind: 'render'; render: 'proxy' | 'final'; progress: number }                          // 0..1
  | { kind: 'note'; agent: Actor | 'render' }
  | { kind: 'job.done'; score: number | null; note?: string }     // note: the job finished early, and why; score null: no draft was reviewed
  | { kind: 'job.stopped'; outcome: 'failed' | 'cancelled'; reason: string }   // the other ways a job ends: no result follows
);
export type SceneKind = SceneEvent['kind'];
// Runtime list of every kind, keyed so that adding a union member without listing it here fails type-checking.
export const SCENE_KINDS: Record<SceneKind, true> = {
  'job.start': true, phase: true, 'agent.state': true, 'agent.focus': true, handoff: true, mark: true,
  edl: true, ticket: true, render: true, note: true, 'job.done': true, 'job.stopped': true,
};
export type SceneEventBody = SceneEvent extends infer E ? (E extends unknown ? Omit<E, 't'> : never) : never;

// The best draft the Critic has reviewed: what the final render needs to be that draft again. The cut itself is `edls`
// (append-only), so a draft is named by its EDL version; captions and the paper edit are replaced by every rework.
export interface Draft { review: number; score: number; edlVersion: number; paperEdit?: PaperEdit; captions?: CaptionCue[]; tickets: Ticket[] }

export interface ProjectState {
  dir: string; assets: Asset[]; brief: string; stylePack: StylePack;
  layers: AudioLayer[]; output?: Output; origin?: Origin;
  media?: MediaIndex; paperEdit?: PaperEdit; edls: EDL[]; captions?: CaptionCue[];
  renders: Render[]; reviews: Review[]; tickets: Ticket[];
  best?: Draft;   // the highest-scoring reviewed draft; a later one that scores lower never replaces it
  shipped?: { score: number | null; note?: string };   // what the final render is, chosen once; a resumed run reports it again
}

export type Patch = Partial<Omit<ProjectState, 'dir' | 'assets' | 'brief' | 'stylePack' | 'layers' | 'output' | 'origin' | 'best' | 'shipped'>>;

// The one LLM seam. Live = the provider chosen in llm-config.ts, with a forced call to one tool; tests = scripted fake.
// An agent names its role; the provider's config decides the model (llm-config.ts).
export type LLMRole = Exclude<AgentName, 'archivist'>;
export interface LLMRequest {
  role: LLMRole;
  system: string; prompt: string; images?: { path: string }[];
  schema: object;            // JSON schema of the single tool the model must call
}
export type LLM = (req: LLMRequest) => Promise<unknown>;

export interface Agent { run(s: ProjectState, llm: LLM, tickets: Ticket[]): Promise<Patch> }
