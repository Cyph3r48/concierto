# Concierto design system

## Visual hierarchy

Use one prominent action per task. Keep the edit brief and live model readiness visible together on wide screens. On narrow screens stack them with the form first. Put the six production steps below the workspace tabs. Keep a single set of controls for both desktop and mobile.

- Midnight uses #0c0d14 behind #171923 panes. Use #b4a3ff for actions, #191331 on action fills, and #a4a9c1 for secondary labels.
- Light uses #f4f5fa behind white panes, #6042d4 for actions and #575c73 for secondary labels.
- Use the shared variables in styles/tokens.css and styles/studio/tokens.css. Media and the 3D room keep dark surroundings in both themes.
- Use locally bundled Adwaita Sans at 28–38 px for page titles, 20–22 px for section titles, 15–16 px for copy and 13–14 px for supporting labels. Use tabular figures for durations and costs. Reserve monospace for paths and model IDs.
- Use a 4 px spacing grid. Prefer 12–16 px inside groups, 20–24 px pane padding and 24–40 px between sections. Outer panes use 22 px corners, inner media 16 px and controls 14 px. Use pills for tabs and status. Keep focus rings visible and interactive targets at least 44 px high.
- Use labels along with color for status. Check text contrast against the actual background, including muted labels and disabled-looking live states. Aim for at least 4.5 to 1 for text.

## Editing room

Maestro wears a headset. Reel carries film, Plot carries a flag, Snip uses scissors, Quill wears a plume and Lens has a monocle. Keep the same color families in CrewArt.tsx and the Three.js cast. Only four agents have a model picker.

A floor ring indicates focus or activity. A clip crosses the peer handoff arc while the baton cues the next agent. The wall lights reflect activity. They do not measure audio. The display represents render progress. The actual output plays under the stage.

Keep controls neutral during an edit. Preserve hover for task details, click to follow and Escape to restore automatic framing. Respect reduced motion by suppressing token flights, meter oscillation and camera drift. Reuse geometry and instance repeated objects. Keep Three.js in the lazy job view.

## Review before merging

Build and run both themes on small and large screens. Capture Projects, every step, Settings, the Maestro queue and running, stopped, finished early and completed jobs. Check keyboard focus, long model names, empty states, hover labels, reduced motion and the final row. Profile frame times on integrated graphics. Use a simulated job and run the checks in AGENTS.md.
