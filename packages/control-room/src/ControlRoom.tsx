/**
 * The Control Room as a React component: one canvas that owns a three.js scene, fed by SceneEvents.
 *
 *   <ControlRoom events={events} />
 *
 * `events` is the job's events in order and only ever grows; the component hands each new one to
 * the scene once. `ending` is for a caller that knows the job is over when the events do not say so (the editor was killed): it
 * is handed to the scene after the events, once, and ignored if the events end the job as well.
 * Mount a fresh component (a new `key`) for another job. The size of a bot is
 * `botpx` CSS px (32 to 160, adaptive default), or `?botpx=` in the page's URL when the prop is left out,
 * as in the prototype. `?calm` uses the reduced-motion setting.
 */
import { useEffect, useRef, useState } from "react";
import "./control-room.css";
import { mountRoom, type Room, type SceneEvent } from "./room.js";

export interface ControlRoomProps {
  events: readonly SceneEvent[];
  /** A `job.stopped` event the caller made because the job is over and `events` do not end it. */
  ending?: SceneEvent | null;
  /** How tall a bot stands on screen, in CSS px. Default scales with canvas height, clamped to 32..160. */
  botpx?: number;
  /** Reduced motion: no gait, a fixed camera. Default: the user's setting, or `?calm`. */
  reduced?: boolean;
  /** @deprecated Retained for older callers. The enamel models have no fur layers. */
  shells?: number;
  className?: string;
  /** Called once the scene is up, with the handle a test or a screenshot tool can read (`snapshot`, `info`, `measure`). */
  onReady?: (room: Room) => void;
}

const param = (name: string) => new URLSearchParams(window.location.search).get(name);

export function ControlRoom({ events, ending, botpx, reduced, className, onReady }: ControlRoomProps) {
  const host = useRef<HTMLDivElement>(null);
  const room = useRef<Room | null>(null);
  const fed = useRef(0);
  const latest = useRef(events);
  latest.current = events;
  const lastEnding = useRef(ending);
  lastEnding.current = ending;
  const sentEnding = useRef<SceneEvent | null>(null);
  const ready = useRef(onReady);
  ready.current = onReady;
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    // Each new try waits longer, so a graphics card that keeps failing is not hammered.
    const patience = Math.min(60_000, 3_000 * 2 ** attempt);
    const retry = () => setAttempt((n) => n + 1);
    let next: Room;
    try {
      next = mountRoom(el, {
        patience,
        onGone: retry,
        botpx: botpx ?? (param("botpx") ? Number(param("botpx")) : undefined),
        reduced: reduced ?? (window.matchMedia("(prefers-reduced-motion: reduce)").matches || window.location.search.includes("calm")),
      });
    } catch (error) {
      console.warn("The Control Room could not start its graphics", error);
      el.querySelector<HTMLElement>(".cr-recovery")!.hidden = false;
      const timer = setTimeout(retry, patience);
      return () => clearTimeout(timer);
    }
    room.current = next;
    fed.current = 0;
    // A scene that mounts late (or again, in strict mode) is caught up with everything so far.
    for (const e of latest.current) next.dispatch(e);
    fed.current = latest.current.length;
    sentEnding.current = lastEnding.current ?? null;
    if (sentEnding.current) next.dispatch(sentEnding.current);
    ready.current?.(next);
    return () => {
      next.dispose();
      room.current = null;
    };
    // The scene is rebuilt only when how it is drawn changes or its canvas is gone, never for new events.
  }, [botpx, reduced, attempt]);

  useEffect(() => {
    const r = room.current;
    if (!r) return;
    for (let i = fed.current; i < events.length; i++) r.dispatch(events[i]!);
    fed.current = events.length;
  }, [events]);

  // After the events, so a job that ends by itself has already said so and this one is ignored.
  useEffect(() => {
    if (!ending || ending === sentEnding.current) return;
    sentEnding.current = ending;
    room.current?.dispatch(ending);
  }, [ending]);

  return <div ref={host} className={className} role="img" aria-label="The Maestro crew at work on the edit" />;
}
