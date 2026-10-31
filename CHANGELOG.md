# Changelog

## v0.1.2 — 2026-10-30

### Changed
- **Bigger chrome buttons** — the storage-status cloud, Bodies & Sketches, Fit all and Home view buttons now match the thumb-sized undo/redo buttons. Tapping the cloud saves right away and tells you whether the part went to your server or stayed on the device.
- **Body menu replaces the body action bar** — tapping a body in *Bodies & Sketches* (or long-pressing / right-clicking it in the view) opens a menu right there with Move / Copy, Pattern, Mirror, Hide/Show, Rename, Mass & Size and Delete. Tap outside or press Esc to dismiss. On phones the panel steps aside when a tool needs the view.
- **Title case** for *Move / Copy*, *Mass & Size* and *Bodies & Sketches*.

### Fixed
- **Grid step is honoured along the axes** — sliding a point along the X or Y axis (or along a horizontal, vertical or sloped sketch line) now steps by the grid instead of giving free values like 8.897; turn *Grid* off for free positions on a line.
- **Nothing shows or picks through the part** — edges hidden behind the model are no longer highlighted or selectable (hover, tap, and feature picks), in both perspective and orthographic views. Selection highlights are depth-tested, so a selected edge that rotates behind the part disappears instead of drawing over it. The same goes for sketch profiles, origin planes and round faces behind other faces.

## v0.1.1 — 2026-10-30

### Changed
- **Bigger undo / redo buttons** — thumb-sized targets in the top bar (and more room for them on phones while sketching).
- **Esc is "cancel" everywhere** — closes dialogs, the tool tray and the bodies panel, cancels a feature, leaves measure/section, clears a selection. In a sketch it steps back one level at a time: pending shape → shape in progress → selection → tool → leaves the sketch (a brand-new, empty sketch is removed again).
- **Enter is "confirm" everywhere** — presses a dialog's main button, adds/updates the open feature (also from inside a number field), finishes the pending shape or line chain, and finishes the sketch when nothing is in progress.
- **Sketch drawing flow** — press to place the start point and drag to fine-tune it (live X/Y readout); after the last click the shape waits with its size box focused so you can type exact numbers; Enter or ✓ finishes it.
- **Snapping settings** — a master switch plus per-target toggles (endpoints, centres, midpoints, lines & curves, origin, axes, horizontal/vertical, grid) and a fixed or zoom-following grid step.

### Fixed
- **Axis snapping setting is honoured by the grid** — with *Axes* off, grid snapping no longer pulls points onto the X/Y axes (and with *Origin* off, not onto 0,0).
- **Internal threads** — picking the wall of a hole now makes an internal thread (the hole is re-cut to the thread's major diameter); shafts still get external threads.
- **Orbit direction** — dragging up tilts the near edge of the model up.
- **No more squashed views** — panels and sheets shift the model instead of distorting it, and the model keeps its on-screen size when the viewport changes height.

## v0.1.0 — 2026-10-30

First public release: touch-first parametric CAD PWA with an OpenCascade kernel, FreeCAD's planegcs sketch solver, extrude/revolve/primitives/fillet/chamfer/shell/holes/real threads/text, pattern/mirror/move/combine/split, measure/section/mass, STL/3MF/STEP export, offline mode with server sync, Docker image, Unraid template and GHCR CI.
