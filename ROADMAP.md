# DadCAD roadmap

A living list of where DadCAD is heading: ideas waiting their turn, ones deliberately put off, and what has
already shipped from this list. Every idea is judged against one goal — **get from an idea to a physical
print as fast as possible, on whatever device is closest.**

How to read it:

- **Next up** — likely in the next release or two.
- **Ideas** — worth doing; not scheduled yet. New ideas land here first.
- **Deferred** — decided against *for now*, with the reason, so the decision isn't re-litigated from scratch.
- **Shipped** — moved here (with the version) once released.

Last updated: v0.7.2 (November 2026) — with a research pass on what trips people up when designing for FDM (see
[Research notes](#research-notes) at the end).

---

## To fix

Things that don't work well enough today, most important first.

| Problem | What goes wrong | Direction |
|---|---|---|
| **Mesh import: what's left** | Meshes are now repaired (welded, re-oriented, small gaps closed, slivers dropped) and rebuilt into editable solids, but units are still guessed, 3MF build-plate transforms come in oddly, and very big or mostly-freeform meshes stay meshes | Ask for units when a file doesn't say (a 2 mm part was probably inches); bring 3MF objects in at their plate positions; build freeform areas as a few smooth patches instead of thousands of facets; recognise variable fillets, unequal chamfers, slots and pockets as steps |
| Pattern / mirror copies don't keep Split Face lines through later steps | The copies get the split faces, but a later change to a copy can merge them back | Carry the split lines over to the copies, transformed with them |
| Automated regression tests in CI | Engine and UI checks run by hand today, so a change can quietly break an older feature | Run the engine tests and a Playwright smoke test (sketch → extrude → fillet → export, on desktop and phone) on every push |

## Next up

The strongest ideas from the November 2026 research pass, ranked. Each one goes after a problem that comes up
again and again in design guides and forums, and none of them is something a slicer can fix after the fact.

| # | Idea | The problem it solves | Shape of it |
|---|---|---|---|
| 1 | **My printer: fit calibration** | Holes almost always print undersized, and by how much depends on the diameter, the material, even the colour and which way the hole points. CNC Kitchen found ~0.25 mm on M3 insert holes; people keep a spreadsheet or just drill afterwards | Settings → *My printer* prints a small gauge (holes and pegs from 2–12 mm, vertical and sideways, labelled). You type what you measured, or tap the smallest peg that fit. DadCAD fits a correction curve per printer + material and applies it to every hole, insert, nut trap, fit preset and thread from then on — the design keeps its true size; only the exported mesh is compensated. Several profiles (PLA / PETG / ABS, 0.4 / 0.6 nozzle); pick one when exporting |
| 2 | **Test-print a feature** (fit coupons and tolerance ladders) | The biggest frustration in every thread: hours of printing between iterations, and a whole part reprinted because one clip or hole was wrong | Select a feature (or drag a box round an area) → *Test print*: DadCAD cuts out just that region with a thin base, in the orientation the real part prints, and exports it. Optional **ladder**: 3–5 copies side by side at −0.1 … +0.2 mm offsets, each engraved with its value; whichever fits, tap it and the offset goes into the design |
| 3 | **Thin-wall and small-detail check** | Walls between one and two nozzle widths print badly or not at all, and text thinner than ~0.6 mm or engraved shallower than ~0.5 mm vanishes — but CAD shows it all perfectly | Inspect → *Thin walls & details*: shade walls by how many perimeters they'll get (for the chosen nozzle), flag gaps too narrow to print, letter strokes and engravings too fine, and feature heights that fall between layers. Each finding offers a fix (thicken to 2 / 3 perimeters, deepen the engraving) |
| 4 | **Round for printing** | The guides agree: chamfer the edges that face the bed (a fillet there is a bad overhang), fillet the vertical ones; and a small chamfer on the bed edge stops elephant's foot from ruining fits — but that's dozens of picks | One pick on a body (or in Avoid supports): fillets on vertical edges, 45° chamfers on downward-facing edges, fillets on top edges, plus an optional 0.3–0.5 mm **bed-edge chamfer**. Respects the current print orientation and updates if it changes |
| 5 | **More ways to fasten and press-fit** | Round press-fit holes stretch and crack, and self-tapping screws, magnets, bearings and dowels each need their own sizing that people look up every time | New Hole kinds: **crush ribs** (3–6 ribs that crush on assembly), **hex / square press-fit** (corners flex instead of stretching), **thread-forming lobes** for screws without inserts, **self-tapping pilot** (by screw size and material), **slot** (an oblong hole for adjustment), **magnet pocket** (disc / block presets, press-fit or glue), **bearing seat** (608, 625, 6800 series…) and **dowel pin**. All sized through *My printer* when it's set |
| 6 | **Split with connectors** | Parts bigger than the bed, or with no orientation that suits every load, have to be printed in pieces — and lining the pieces up is the hard part | Split Body gains connectors along the cut: dowel-pin holes, printed pegs with clearance, dovetail keys, or screw bosses with inserts. *Fit to bed* suggests cut planes from the bed size (pulling a simple bed-size setting forward from the deferred printer profiles) |

## Ideas

Rough order within each group: most useful for printing first.

### Fit, strength and printing tricks

| Idea | Why it matters | Notes |
|---|---|---|
| **Embed hardware with an automatic pause** | Captive nuts, magnets and bearings sealed inside a print are strong and tidy, but you have to work out the right layer and add the pause in the slicer by hand | Mark a pocket as *embedded*; DadCAD works out the layer just below its roof and writes the pause into the 3MF (PrusaSlicer, Bambu Studio and OrcaSlicer each keep per-layer pauses in their 3MF — check each one reads it). Needs a layer-height setting |
| **Layer lines and load direction** | Parts can be around 3× weaker pulled across the layers than along them, and slicers orient for supports and bed contact, never for strength | Show layer lines on the model as it sits; drop a load arrow (pull, bend, twist) on a face and DadCAD says whether it runs along or across the layers, and which orientation fixes it. Print check's *best orientation* weighs strength too. The snap-fit generator warns when its beam would bend across layers |
| **Reference (non-printing) bodies** | Designing a case or mount around a real thing — a phone, a PCB, a bolt — means modelling it and then remembering not to print it | Mark any body (or an imported STEP / STL) as *reference*: drawn ghosted, used for snapping, measuring, overlap and print-in-place checks, never exported |
| **Hardware and board library** | The same handful of parts gets measured again for every project | Ready reference bodies for metric bolts, nuts, washers, inserts, magnets and bearings, and outlines + mounting holes of common boards (Raspberry Pi, Pi Pico, Arduino Uno / Nano, ESP32 DevKit, common buck converters). Drop one in, place standoffs on its holes in one tap |
| **Preflight on export** | Beginners only find out about a problem when the print fails | Exporting runs a short checklist first: closed solid, overlapping bodies, thin walls, unsupported areas, part size (a 2 mm-wide part was probably meant to be inches), fits the bed, tiny text. Green ticks go straight through; anything else shows one line each with *Fix* or *Export anyway* |
| **Strength modifiers in 3MF** | Walls matter far more than infill (CNC Kitchen), and a boss or clip often wants more of both than the rest of the part | Mark a body or a region *strong*; the 3MF carries more walls / infill for just that region as a modifier (per-object settings that PrusaSlicer, Bambu Studio and OrcaSlicer read from their 3MFs) |
| **Sacrificial bridges and stepped counterbores** | A counterbore or hole in a ceiling (printed upside down) needs support — or a trick most people don't know | New Avoid-supports fixes: a one-layer sacrificial bridge you drill out, or the stepped-bridge counterbore (two one-layer steps of crossing bridges) that needs no clean-up at all |
| **Mouse ears** | Thin corners lift; a full brim is a chore to clean off | One tap adds small one-layer discs under sharp corners that touch the bed, easy to snap off |
| **Measure with digital calipers** | Measuring the real thing is half of every repair or mount | Make sure a Bluetooth caliper in keyboard (HID) mode types straight into the size box on every device — DadCAD's own keypad mustn't block it. Later, Web Bluetooth for calipers that stream values (Chrome on desktop and Android; iOS Safari has no Web Bluetooth) |
| **Version stamp** | You print three revisions and can't tell them apart | Engrave the part's name and a revision / date on a chosen face; it updates itself every export |

### Modeling

| Idea | Why it matters | Notes |
|---|---|---|
| Pattern features, not just bodies | Rows of holes, slots and ribs are the most common pattern in printed parts | Pattern a hole or cut across a face (linear, grid, circular, along a path) and keep it live in the timeline |
| Gridfinity bins and baseplates | Hugely popular storage system for printed organisers | A generator: grid size, height units, dividers, label tab, magnet holes |
| Multiboard / openGrid / Multiconnect mounts | The wall-storage systems everyone prints holders for | Add the snap or connector profile to the back of any body in one tap, so any design becomes a mount |
| Ribs, gussets and screw bosses | The everyday stiffening features of enclosures and brackets, fiddly to sketch each time | Draw a line on a face → rib (thickness, height, draft); pick two faces → gusset; pick a point → boss with a pilot or insert hole and a fillet at the root |
| Vents and grilles | Every enclosure needs airflow or a speaker grille | Fill a sketch region on a face with slots, hexes or circles at a set bar width. (Not for saving plastic — holes add perimeters, so they usually add material and time) |
| Living hinges and flexures | Compliant parts replace pins and springs, but only work if printed flat with the right thickness | Generator: thickness per material (PP / PETG / TPU), length, with hard stops; warns if it wouldn't lie flat on the bed |
| Standard bottle and jar threads | Caps, adapters and funnels for real containers are a top functional print | Presets alongside ISO / UNC: PCO-1881 / 1810 soda bottles, GL45 lab bottles, regular and wide-mouth mason jars, garden-hose thread |
| Lid joints | A lid that lines up and seals needs a lip, a groove and a gap — easy to get wrong | On a split box: lip and groove with your clearance, an optional second lip for a labyrinth seal, and a shadow-line gap so the seam looks deliberate |
| Springs and coils | Common functional printed parts | Helix generator with pitch, turns and wire profile; reuse the thread machinery |
| Variable fillets | Organic transitions | Niche for printing; tricky to show on a phone |
| Text on cones and spheres | Labels on tapered cups and domes | Cylinders (inside and out) are done; cones need the letters to taper |
| Sweep with twist and scale; lofts with guide rails | Handles, horns, ducts | Extends the existing Sweep and Loft |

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
| Flush multi-colour text and logos | Text inlaid flush in another colour — on the bed face or the top — is one of the most asked-for prints | Text / imported SVG as its own body sunk flush to a depth in whole layers, exported as a separate coloured part of the same 3MF object |
| Image → relief or lithophane | Photo gifts are a favourite first print | Image to height map on a flat or curved panel; lithophane with frame and stand |
| More Avoid-supports fixes | Some spots are only explained today | Swap a bottom-edge fillet for a chamfer, a pillar under the middle of a long bridge, 45° slopes under flat overhangs with no wall (see also sacrificial bridges above and Round for printing in Next up) |
| Estimated print time and filament | Decide before slicing | Rough estimate from volume, walls and layer height; exact numbers come with slicer hand-off |

### Files and workflow

| Idea | Why it matters | Notes |
|---|---|---|
| Insert a part from another part | Reuse a bracket or a knob without redrawing it | Bring in as a linked body that updates when the source part changes |
| Configurations (size tables) | One design, several sizes (small/medium/large) | Rows of variable values; export any row — and export several rows side by side, which is how tolerance ladders are built |
| Folders and notes in the timeline | Long parts get hard to follow | Group steps, add a note to a step |
| More templates | Every template removes a blank-screen moment | Candidates: hinge box, phone stand, drawer divider, pegboard hook, battery holder, plant pot with drainage, label tag |
| Select a whole sketch from the Bodies & Sketches list | Picks every shape of a sketch at once, ready to extrude | Tapping a sketch's name edits it today; would need a separate select affordance |
| Region picks on face sketches follow edits | A picked shape stays picked after its sketch is edited | Picks are dropped today when the sketch is redrawn |

## Deferred

| Idea | Deferred because | Revisit when |
|---|---|---|
| Slicer hand-off (open in OrcaSlicer / Bambu Studio / PrusaSlicer, send to OctoPrint / Moonraker / Bambu) | Printers need G-code, which means slicing; doing it well needs a slicer in the container plus printer profiles. Not the priority for v0.3 | After v0.3 — start with "open in slicer" links before any direct-to-printer printing |
| Printer bed profiles in Print check (bed-fit warning, plate arrangement) | Bundled with the slicer hand-off work (a plain bed-size setting comes forward with *Split with connectors*) | Alongside the slicer hand-off |
| Guided tutorials | Built, but every change to the tools means re-checking and re-recording them, which slows everything else down; paused (greyed out, *Coming soon*) while the rest of DadCAD settles | When the tools and layout are stable |
| Jointed assemblies (joints, motion, mates) | A second product's worth of work; Move plus print-in-place hinges cover most printing needs | When multi-part mechanisms come up often |

## Shipped

| Idea | Version |
|---|---|
| Double-click (double-tap) a flat face or construction plane to sketch on it; the timeline starts hidden | v0.7.2 |
| Show / hide the timeline from a history-clock button at the bottom right of the view | v0.7.1 |
| Construction planes, axes and points (offset, angled, mid, 3-point and tangent planes; axes along edges, holes, through points, square to faces, where planes meet; points and midpoints) to sketch on, mirror, split, pattern, move and revolve round, and project into sketches; points as Move's pivot and a circular pattern's centre; the File menu under the logo | v0.7.0 |
| Meshes rebuilt into editable solids on import (Unfacet's recognition, ported), with their fillets, chamfers, holes and threads as steps — threads matched to the nearest ISO / UNC / UNF size; flat-bottomed holes; much faster hole patterns | v0.6.0 |
| Move arrows drawn as they really lie in space (foreshortened, darker pointing away, fading end-on); the move dot is the rotate button, with Done / Esc to finish a move in other tools; a smooth rotate arrow while orbiting, coloured for its axis with its circle and axis drawn in 3D | v0.5.2 |
| A labelled, polished timeline with dots to tap between steps, jump-to-end, and ◀ ▶ (and ← →) stepping while rolled back; undo on a freshly opened part | v0.5.1 |
| Command search; see-through bodies, X-ray and per-body section hatching; UI size setting; print-in-place gap check; text wrapped round cylinders; fillet / chamfer a whole face or body; heat-set insert, nut-trap and fit presets; teardrop holes and Avoid supports | v0.5.0 |
| Much faster real geometry (threads, knurls, gears), results kept between sessions, instant undo / redo; delete sketches from the model and a sketch menu; undo / redo at the bottom left of the view | v0.4.1 |
| Shapr3D-style tool controls (tool name and Confirm in the top bar, Parameters, Selections, banner), move / rotate controls on the model, value tags, DadCAD's own number keypad everywhere; interactive tutorials; spline and model-edge sweeps; spline trim / offset; sketches that follow their face; no page zoom | v0.4.0 |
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

## Research notes

What the November 2026 ideas came from. Recurring problems, roughly by how often they came up:

1. **Fit and tolerance** — holes undersized and varying by material, colour and orientation; interference fits;
   matching metric hardware; hinges fusing below ~0.3 mm.
2. **Iteration time** — long prints between attempts; small mistakes found only after a full print; people print
   "mules", thin slices and test coupons to cope.
3. **Overhangs, bridges and supports** — the 45–60° limit, ceilings over holes and counterbores, fillets on the bed side.
4. **Strength and orientation** — layer-line anisotropy, walls vs infill, clips that snap across layers.
5. **Walls and fine details** — walls that aren't a whole number of perimeters; text too thin or too shallow.
6. **Big parts** — splitting and lining the pieces back up.
7. **Fastening** — heat-set inserts vs self-tapping vs printed threads vs captive nuts, each sized differently.

Sources:

- [Design for 3D-Printing — Rahix](https://blog.rahix.de/design-for-3d-printing/) (the most complete rule set: teardrops, seams, hex and crush-rib fits, sacrificial and stepped bridges, mouse ears, flexures, text limits, vase mode)
- [Are our heat-set insert datasheets wrong? — CNC Kitchen](https://cnckitchen.com/blog/are-our-heat-set-insert-datasheets-wrong)
- [Print orientation — angled printing can make parts stronger (CNC Kitchen video, Bambu forum)](https://forum.bambulab.com/t/print-orientation-angled-3d-printing-can-make-parts-stronger/224404)
- [Modeling with 3D printing in mind — Prusa Knowledge Base](https://help.prusa3d.com/article/modeling-with-3d-printing-in-mind_164141)
- [What's your biggest struggle when designing parts? — r/DesignforFDM](https://axebps-redlib.hf.space/r/DesignforFDM/comments/1h0d9x3/whats_your_biggest_struggle_when_designing_parts)
- [3D printed unit tests and tolerances — Markforged](https://markforged.com/blog/3d-printed-unit-tests)
- [Comparing ways to add threads to your 3D prints (Thomas Sanladerer) — Hackaday](https://hackaday.com/2025/01/11/comparing-ways-to-add-threads-to-your-3d-prints)
- [Combatting hole shrinkage (with data) — Bambu Lab forum](https://forum.bambulab.com/t/combatting-hole-shrinkage-with-data-inside/239464)
- [Make flush prints — Bambu Lab forum](https://forum.bambulab.com/t/make-flush-prints/236241)
- [Overhang settings: Make overhangs printable — OrcaSlicer wiki](https://www.orcaslicer.com/wiki/print_settings/quality/quality_settings_overhangs)
- [FeatureScripts for robot design — FRCDesign](https://frcdesign-org.pages.dev/resources/featurescripts) (gussets, electronics hole patterns, lightening, insert hole sizes)
- [Sylvac caliper input for FreeCAD — 0l.de](https://0l.de/blog/2026/04/sylvac-freecad-input/)
- [YAPP parametric project box generator](https://github.com/mrWheel/YAPP_Box)
- [MakerWorld overview — All3DP](https://all3dp.com/2/bambu-lab-makerworld-overview/) (MakerLab generators: relief, lithophane, signs)
