/** A SceneEvent as the editor writes it to events.ndjson (see packages/editor/src/types.ts). */
export interface SceneEvent {
  t: string;
  kind: string;
  msg: string;
  [field: string]: unknown;
}

export interface RoomSnapshot {
  phase: string | null;
  done: boolean;
  score: number | null;
  now: number;
  intensity: number;
  bots: Record<string, "idle" | "thinking" | "working" | "blocked">;
}

export interface Room {
  dispatch(event: SceneEvent): void;
  snapshot(): RoomSnapshot;
  info(): { calls: number; triangles: number; geometries: number; textures: number };
  measure(): Record<string, { body: { x: number; y: number; w: number; h: number }; all: { x: number; y: number; w: number; h: number }; mode: string; pos: number[] }>;
  dispose(): void;
}

export interface RoomOptions {
  reduced?: boolean;
  shells?: number;
  botpx?: number;
  capture?: boolean;
  speed?: number;
}

export function mountRoom(host: HTMLElement, options?: RoomOptions): Room;
