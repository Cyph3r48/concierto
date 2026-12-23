# Concierto design system

## Visual hierarchy

Use one prominent action per task. Keep the edit brief and live model readiness visible together on wide screens. On narrow screens stack them with the form first. Put the six production steps below the workspace tabs. Keep a single set of controls for both desktop and mobile.

- Synthwave fades from #173e65 to black. Keep the first 75% of the header black. Use electric blue #38adff and orchid #ef87ff for sharp tab rims, with a heavier inset on selection. Reel teal #4ae6c6 marks new project and editing actions. Never add a blurred shadow to a tab. Only the backdrop moves with scroll and reduced motion leaves it still.
- Mint uses #e6faee behind white panes, #7035cc for actions and #605374 for secondary labels. Use subtle crew tints on tool icons and portrait backgrounds.
- Use the shared variables in styles/tokens.css and styles/studio/tokens.css. Media and the 3D room keep dark surroundings in both themes.
- Use locally bundled Adwaita Sans at 28–38 px for page titles, 20–22 px for section titles, 15–16 px for copy and 13–14 px for supporting labels. Use tabular figures for durations and costs. Reserve monospace for paths and model IDs.
- Use a 4 px spacing grid. Prefer 12–16 px inside groups, 20–24 px pane padding and 24–40 px between sections. Outer panes use 22 px corners, inner media 16 px and controls 14 px. Use pills for tabs and status. Keep focus rings visible and interactive targets at least 44 px high.
- Use labels along with color for status. Check text contrast against the actual background, including muted labels and disabled-looking live states. Aim for at least 4.5 to 1 for text.

## Editing room

Maestro wears a headset. Reel carries film, Plot carries a flag, Snip uses scissors, Quill wears a plume and Lens has a monocle. Both CrewArt.tsx and crew/portrait.js use the palette in identity.ts. Keep the heads at a 92 to 78 width-to-height ratio with a dark 78 by 52 visor and capsule eyes. Only four agents have a model picker.

A floor ring indicates focus or activity. A clip crosses the peer handoff arc while the baton cues the next agent. Each desk has an activity light. The upper strip shows render progress. The ruler below it places story beats, cuts, captions and review notes in time. Station counters follow the edit events. Lens moves next to the owner of an open review note during rework. This does not trigger an additional model call. The actual output plays under the stage.

Keep controls neutral during an edit. Preserve hover for task details, click to follow and Escape to restore automatic framing. Respect reduced motion by suppressing token flights, gait and camera drift. Reuse geometry and instance repeated objects. Keep Three.js in the lazy job view.

## Review before merging

Build and run both themes on small and large screens. Capture Projects, every step, Settings, the Maestro queue and running, stopped, finished early and completed jobs. Check keyboard focus, long model names, empty states, hover labels, reduced motion and the final row. Profile frame times on integrated graphics. Use a simulated job and run the checks in AGENTS.md.
