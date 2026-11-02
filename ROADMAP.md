# DadCAD roadmap

A living list of where DadCAD is heading: ideas waiting their turn, ones deliberately put off, and what has
already shipped from this list. Every idea is judged against one goal — **get from an idea to a physical
print as fast as possible, on whatever device is closest.**

How to read it:

- **Next up** — likely in the next release or two.
- **Ideas** — worth doing; not scheduled yet. New ideas land here first.
- **Deferred** — decided against *for now*, with the reason, so the decision isn't re-litigated from scratch.
- **Shipped** — moved here (with the version) once released.

Last updated: v0.3.4 (November 2026).

---

## Next up

| Idea | Why it matters | Notes |
|---|---|---|
| Spline paths for Sweep | Smooth handles, cable routes and pipes traced from a photo | Splines are in sketches now; Sweep only takes lines, arcs and circles as its path |
| Trim and offset for splines | Splines currently can't be cut back or offset | Trim removes the whole curve today; offset explains it isn't supported |
| Sketch planes that follow their face | A sketch on a face keeps its original position if the face moves upstream | Linked projections follow the model; the sketch plane itself doesn't yet |

## Ideas

| Idea | Why it matters | Notes |
|---|---|---|
| Interactive tutorials for people new to CAD | Takes someone who's never used CAD to a finished, printable part — the biggest hurdle for new users | A **Tutorial** button on the "What are we making?" page offers three levels, each a guided walk-through of making one real part: **Basics** (sketch, dimensions, extrude, export), **Basics + intermediate** (adds constraints, fillets, holes, cuts, the timeline) and **Everything** (a fuller tour: patterns, mirror, shell, revolve, photo tracing, print check and so on). Steps highlight the next button or field, wait for the user to do it, check the result and nudge if it's off; skippable, resumable, and works on a phone as well as desktop |
| Sweeps along model edges | Lips, gaskets and rails that follow an existing edge | Pick edges on the model as the path instead of a path sketch |
| Variable fillets | Organic transitions | Niche for printing; tricky to show on a phone |
| Linked (parametric) sketch offsets | Offsets that resize with the original | Today offsets stay parallel but don't share one driving value |
| More "Make a…" parts | Every template removes a blank-screen moment | Candidates: hinge box, phone stand, drawer divider, pegboard hook, battery holder, plant pot with drainage, label tag |
| Photo underlay: lens-distortion correction | Wide phone lenses bow straight edges near the corners | Perspective correction is done; barrel distortion isn't |
| Photo underlay: auto-detect the paper's corners | Saves four taps | Edge detection on the photo, then fine-tune with the magnifier |
| Select a whole sketch from the Bodies & Sketches list | Picks every shape of a sketch at once, ready to extrude | Tapping a sketch's name edits it today; would need a separate select affordance |
| Region picks on face sketches follow edits | A picked shape stays picked after its sketch is edited | Picks are dropped today when the sketch is redrawn |
| Edge tracing from the photo | Turn a high-contrast outline straight into sketch geometry | Contour detection → spline fit; always editable afterwards |

## Deferred

| Idea | Deferred because | Revisit when |
|---|---|---|
| Slicer hand-off (open in OrcaSlicer / Bambu Studio / PrusaSlicer, send to OctoPrint / Moonraker / Bambu) | Printers need G-code, which means slicing; doing it well needs a slicer in the container plus printer profiles. Not the priority for v0.3 | After v0.3 — start with "open in slicer" links before any direct-to-printer printing |
| Printer bed profiles in Print check (bed-fit warning, plate arrangement) | Bundled with the slicer hand-off work | Alongside the slicer hand-off |
| Jointed assemblies (joints, motion, mates) | A second product's worth of work; Move plus print-in-place hinges cover most printing needs | When multi-part mechanisms come up often |

## Shipped

| Idea | Version |
|---|---|
| Split Face, Modify / File / Inspect menus in the touch layout, Variables in Settings | v0.3.4 |
| Drag arrows in true perspective, always outside the part, red for negative; camera-lit shadows; smooth seamless round faces; click-to-jump timeline with fit all | v0.3.3 |
| Create menu categories (desktop fly-outs), Templates, cancel sketch from the rail, arrow shadows and fading, 25 mm origin planes | v0.3.2 |
| Sketch shapes selectable in the model (fills, hover, nested/overlapping regions); Cancel sketch | v0.3.1 |
| Photo underlay for tracing: two-point scale, four-corner perspective straightening, magnifier | v0.3.0 |
| Sketch splines | v0.3.0 |
| Linked (parametric) projected edges | v0.3.0 |
| "Make a…" starter parts | v0.3.0 |
| Drag arrows on the model, navigable timeline, global snapping | v0.2.2 – v0.2.3 |
| Sketch fillet / offset / project / mirror / pattern, push/pull, draft, sweep, loft, print check, knurl, gears, hinges, snap-fits, thumbnails, share links | v0.2.0 |
