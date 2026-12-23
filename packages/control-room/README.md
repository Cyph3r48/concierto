# @concierto/control-room

The Maestro crew as a React component: five editors and a director, drawn with three.js, that
act out a Maestro edit while it runs. It is the face of the Maestro tab (`/maestro/<job>`).

```tsx
import { ControlRoom } from "@concierto/control-room";

<ControlRoom events={sceneEvents} />   // events: the job's SceneEvents, in order, only ever growing
```

| Prop | Default | |
|---|---|---|
| `events` | required | The job's `SceneEvent`s in order. Each new one is handed to the scene once. Use a new `key` for another job. |
| `botpx` | adaptive | How tall a bot stands on screen in CSS px, clamped to 32..160. Without the prop, `?botpx=` in the page URL. |
| `reduced` | the user's setting | No gait, fixed camera. Without the prop, `?calm`. |
| `shells` | 10 | Deprecated. The enamel characters do not use fur layers. |
| `onReady` | none | Called with `{ dispatch, snapshot, info, measure, dispose }` once the scene is up. The app puts it on `window.__crew` for tests and screenshots. |

## Where the events come from

The Studio's `edit-run` job writes the editor's `events.ndjson`; the server publishes each line on
its existing live channel (`GET /api/events`, event type `scene`, frame `{job_id, seq, event}`).
A job page first reads `GET /api/maestro/jobs/:id/scene` (what has happened so far), then follows
the live frames from that `seq`; a gap re-reads the history. `apps/studio/src/lib/maestro.ts` does
this and passes the array to `<ControlRoom>`. The component itself knows nothing about the server.

## Layout of the package

- `src/model.js`, `src/choreo.js`, `src/world.js`, `src/stations.js`: the reducer (events to state), the
  choreography (state to where each bot is and what it does) and the world (layout, bot scale).
  Pure: no three.js, no DOM. `src/*.d.ts` types the parts the app and its e2e use.
- `src/scene.js`, `src/stage.js`, `src/fx.js`, `src/crew/`: the three.js side, the crew, time ruler and render strip.
- `src/room.js`: builds the canvas and the HUD into a host element (`mountRoom`) and runs the loop.
- `src/ControlRoom.tsx`: the React wrapper.
- `test/`: the choreography and bot-size rules, run on a recorded 551-event job (`test/job.ndjson`).

## Bot size

The default height is one eighth of the canvas, bounded to 32–94 px before camera framing. `layoutK` and
`botScale` in `world.js` resize the room around that, and `clampBotPx` keeps it in 32..160.
`test/botpx.test.js` checks that the layout still holds at 32, 64, 96 and 160 px.

## Provenance

Ported from the atelier repo's `prototypes/control-room` (pure JS, no build step). Changes: the
page and its `sources.js` demo feeds are replaced by `room.js` and `ControlRoom.tsx`; `scene.js`
gets a `dispose()` and removes its key handler; imports point at this package's layout. The crew
and kit files are unchanged. three.js is pinned to **0.187.0**, the prototype's version, in
`bun.lock`; it is installed with `bun install --frozen-lockfile --ignore-scripts`. Nothing here
loads from a CDN or font host; everything is served from the app itself.

## Checks

```bash
bun test packages/control-room
bunx tsc --noEmit -p packages/control-room
```

Not checked here: frame rate on a real GPU (the screenshots and e2e run on a software rasteriser),
and the prototype's `show.test.js`, which belongs to the prototype's demo page and was not ported.
