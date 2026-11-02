# DadCAD roadmap

A living list of where DadCAD is heading: ideas waiting their turn, ones deliberately put off, and what has
already shipped from this list. Every idea is judged against one goal — **get from an idea to a physical
print as fast as possible, on whatever device is closest.**

How to read it:

- **Next up** — likely in the next release or two.
- **Ideas** — worth doing; not scheduled yet. New ideas land here first.
- **Deferred** — decided against *for now*, with the reason, so the decision isn't re-litigated from scratch.
- **Shipped** — moved here (with the version) once released.

Last updated: v0.3.4, v0.4.0 under way (November 2026).

---

## In progress — v0.4.0

All five are built and waiting for the v0.4.0 release.

| Idea | Why it matters | Notes |
|---|---|---|
| Interactive tutorials for people new to CAD | Takes someone who's never used CAD to a finished, printable part — the biggest hurdle for new users | A **Tutorial** button on the "What are we making?" page offers three levels, each a guided walk-through of making one real part: **Basics**, **Basics + intermediate** and **Everything**. Steps point at the next button or field, wait for the user to do it, check the result, and can be done for you if you get stuck |
| Spline paths for Sweep | Smooth handles, cable routes and pipes traced from a photo | Sweep only took lines, arcs and circles as its path |
| Sweeps along model edges | Lips, gaskets and rails that follow an existing edge | Pick edges on the model as the path instead of a path sketch |
| Trim and offset for splines | Splines couldn't be cut back or offset | Trim removed the whole curve; offset explained it wasn't supported |
| Sketch planes that follow their face | A sketch on a face kept its original position if the face moved upstream | Linked projections follow the model; the sketch plane itself didn't |

## To fix

Things that don't work well enough today, most important first.

| Problem | What goes wrong | Direction |
|---|---|---|
| **File import, especially STL** | STL imports hardly ever work: most real-world meshes have small holes, flipped or duplicate triangles, or are just big, and turning them into a solid fails or takes too long. Units are guessed, and 3MF files with several objects or build-plate transforms come in oddly | Repair the mesh before making a solid (merge near vertices, fix normals, fill small holes, drop duplicates); for big meshes, keep them as a mesh body you can still measure, cut, combine and export rather than refusing; ask for units when a file doesn't say; bring 3MF objects in as separate bodies at their plate positions; clear messages saying what was fixed or why it failed |
| Pattern / mirror copies don't keep Split Face lines through later steps | The copies get the split faces, but a later change to a copy can merge them back | Carry the split lines over to the copies, transformed with them |
| Automated regression tests in CI | Engine and UI checks run by hand today, so a change can quietly break an older feature | Run the engine tests and a Playwright smoke test (sketch → extrude → fillet → export, on desktop and phone) on every push |

## Ideas

Rough order within each group: most useful for printing first.

### Modeling

| Idea | Why it matters | Notes |
|---|---|---|
| Better mesh → solid conversion | Most downloadable parts are STL; editing them needs real faces | Rebuild flat, cylindrical and other simple surfaces from the mesh so they become proper faces you can push/pull, fillet and measure — the approach from Unfacet (au12/unfacet). Fall back to a faceted solid when a region isn't a simple surface |
| Pattern features, not just bodies | Rows of holes, slots and ribs are the most common pattern in printed parts | Pattern a hole or cut across a face (linear, grid, circular, along a path) and keep it live in the timeline |
| Teardrop holes and "make printable" helpers | Horizontal holes and first-layer flare are the classic print problems | Teardrop or diamond tops for sideways holes; a small chamfer on bottom edges for elephant's foot; flag overhangs that need it |
| Heat-set insert and fit presets | Every functional print needs inserts, nuts or press fits | Hole presets for M2–M5 heat-set inserts, captive nut traps, and press / snug / sliding fit clearances that adjust the hole size |
| Fillet or chamfer a whole body or face loop in one pick | Rounding every edge is the commonest finishing step | Pick a body or a face to fillet all its edges; skip edges that would fail |
| Gridfinity bins and baseplates | Hugely popular storage system for printed organisers | A generator: grid size, height units, dividers, label tab, magnet holes |
| Springs and coils | Common functional printed parts | Helix generator with pitch, turns and wire profile; reuse the thread machinery |
| Variable fillets | Organic transitions | Niche for printing; tricky to show on a phone |
| Sweep with twist and scale; lofts with guide rails | Handles, horns, ducts | Extends the existing Sweep and Loft |
| Text on curved faces | Labels on bottles, knobs and pots | Wrap text round cylinders and cones |

### Sketching

| Idea | Why it matters | Notes |
|---|---|---|
| Show how constrained a sketch is | Beginners can't tell why a sketch moves when they don't want it to | Colour fully fixed geometry differently and say how many sizes are still free |
| Import DXF / SVG into a sketch | Laser, Cricut and drawing files become printable parts | Lines, arcs and Béziers come in as sketch geometry at true size |
| Export a face or sketch as DXF / SVG | Laser cutting and vinyl from the same design | |
| Linked (parametric) sketch offsets | Offsets that resize with the original | Today offsets stay parallel but don't share one driving value |
| Edge tracing from the photo | Turn a high-contrast outline straight into sketch geometry | Contour detection → spline fit; always editable afterwards |
| Photo underlay: auto-detect the paper's corners | Saves four taps | Edge detection on the photo, then fine-tune with the magnifier |
| Photo underlay: lens-distortion correction | Wide phone lenses bow straight edges near the corners | Perspective correction is done; barrel distortion isn't |

### Printing

| Idea | Why it matters | Notes |
|---|---|---|
| Multi-colour by face for 3MF | Multi-material printers are common now | Paint faces or bodies; export colour groups in 3MF |
| Print-in-place clearance check | Moving parts fuse when gaps are too small | Find faces between bodies closer than a set clearance |
| Estimated print time and filament | Decide before slicing | Rough estimate from volume, walls and layer height; exact numbers come with slicer hand-off |

### Files and workflow

| Idea | Why it matters | Notes |
|---|---|---|
| Command search | Find any tool by typing ("fillet", "hole") — fast on desktop, easier than hunting menus | Also lists keyboard shortcuts |
| Insert a part from another part | Reuse a bracket or a knob without redrawing it | Bring in as a linked body that updates when the source part changes |
| Configurations (size tables) | One design, several sizes (small/medium/large) | Rows of variable values; export any row |
| Folders and notes in the timeline | Long parts get hard to follow | Group steps, add a note to a step |
| More templates | Every template removes a blank-screen moment | Candidates: hinge box, phone stand, drawer divider, pegboard hook, battery holder, plant pot with drainage, label tag |
| Select a whole sketch from the Bodies & Sketches list | Picks every shape of a sketch at once, ready to extrude | Tapping a sketch's name edits it today; would need a separate select affordance |
| Region picks on face sketches follow edits | A picked shape stays picked after its sketch is edited | Picks are dropped today when the sketch is redrawn |
| See-through and section shading per body | Seeing inside assemblies of bodies | Per-body transparency and an X-ray toggle |
| Larger UI scale setting | Comfort on small tablets and for older eyes | A size option in Settings |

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
