/** The Control Room, loaded on its own: three.js is the heaviest thing in the app and only the job page needs it. */
import { ControlRoom, type Room, type SceneEvent } from "../../../../packages/control-room/src/index.ts";

declare global {
  interface Window {
    /** The live scene, for a screenshot tool or a test to read (`snapshot()`, `info()`, `measure()`). */
    __crew?: Room;
  }
}

const expose = (room: Room) => {
  window.__crew = room;
};

export default function CrewStage({ events, ending }: { events: readonly SceneEvent[]; ending: SceneEvent | null }) {
  return <ControlRoom events={events} ending={ending} className="crew-stage" onReady={expose} />;
}
