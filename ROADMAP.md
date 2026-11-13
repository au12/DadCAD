# DadCAD roadmap

A living list of where DadCAD is heading: ideas waiting their turn, ones deliberately put off, and what has
already shipped from this list. Every idea is judged against one goal — **get from an idea to a physical
print as fast as possible, on whatever device is closest.**

How to read it:

- **Kernel improvements** — work on the geometry kernel itself: where it's still slower, and what it takes to drop
  OpenCascade altogether.
- **Next up** — likely in the next release or two.
- **Ideas** — worth doing; not scheduled yet. New ideas land here first.
- **Deferred** — decided against *for now*, with the reason, so the decision isn't re-litigated from scratch.
- **Shipped** — moved here (with the version) once released.

Last updated: after v0.20.1 (November 2026: double-click or double-tap a line, circle or arc in sketch Select to type its size. v0.20.0: the sketch tools overhauled — every shape variant (3-point and centre rectangles, parallelograms, 2-point, 3-point and tangent circles, tangent and centre arcs, polygons by their flats or a side, five kinds of slot, ellipses, control-point splines, centerlines, Line + arc), Extend, Break and sketch Chamfer, the constraints as tools; a desktop row of family buttons showing the shape used last, a phone dock of Constrain · Dimension · Draw · Modify · More whose tools go back to Select when done (long-press to keep one on). v0.19.1: the view follows a tool's work as it shrinks, not only as it grows; Confirm stays on what was just made instead of fitting everything; panels and the keypad make room for a part that was all in view and give it back as they close. v0.19.0: turned parts import as one profile sketch spun round its axis, curves as splines, threads as steps — found from the outline where the thread finder misses them; revolved cylinders and cones are cylinders and cones to every tool. v0.18.0: mesh import shows what it found before it goes in — the mesh shaded by steps, faces and facets, with the spots that miss it — and lets you set its tolerance and bring it in as steps, a plain solid or the mesh; the rebuilt part is checked against the mesh's surface, not just its volume, and countersunk holes with a chamfered back edge come back as Hole steps. v0.17.8: an imported part's fillet steps build in the timeline, not only during import — balls read from a STEP keep their seams where the file put them. v0.17.7: mesh import takes rounds that meet at a corner out together and puts them back as steps in the order they were made; the SolidWorks storage unit comes in in 27 s instead of 46, as 268 faces instead of 442, and fillets on big parts build several times faster. v0.17.6: with every step showing, a tap anywhere outside the timeline puts it away; rolled back, only its button does. v0.17.5: lofts between different shapes run straight — a rectangle to a circle isn't twisted. v0.17.4: drag the view cube to turn the view. v0.17.3: "Round all edges" and "Bevel all edges" from a body's menu go in again. v0.17.2: a shape revolved round a line through its middle works — a circle round its diameter makes a ball. v0.17.1: threads draw smoothly again, sampled on a grid instead of going through the kernel's mesher, which folded them. Before that, v0.17.0: OpenCascade is gone from the app — STEP assemblies, offset surfaces and files that don't quite close are read by DadCAD itself, mesh import rebuilds solids on WASMLib, and older projects' rebuilt bodies turn into STEP as they open; bolts, many holes at once and shells build faster. What's left on the kernel is under [Kernel improvements](#kernel-improvements)). The research pass on what trips people up when designing for FDM (v0.11.2) is in
[Research notes](#research-notes) at the end.

---

## To fix

Things that don't work well enough today, most important first.

| Problem | What goes wrong | Direction |
|---|---|---|
| Mesh import: variable fillets from other CAD | DadCAD's own variable fillets come back, but one made in another program is a canal surface the recognition sees as many cylinders, so it stays part of the solid | Fit a varying-radius rolling ball along the chain of thin cylinders |
| Mesh import: rounds left in the base block its sketches | Rounds that meet in a ball, and a round carried on round an inside-corner fillet, now come off together (v0.17.7), but some still stay and keep the base an imported solid: a round that has rounded a face away altogether (the phone holder's lip ends, where a small bevel meets them too), the hook's curl, and on the storage unit every compartment but the first. Its "drawer lips" turned out not to exist: SolidWorks cut each long 0.75 mm wall-top round into a few facets the length of the compartment, so the round came back as tilted strips and scraps, and the corner pieces at its two ends joined up along them into one "corner" the compartment's length | On `wip/storage-sketches`: the strips are joined back into the round and the corners split, so all 84 rounds are found (28 now). Still to do before it ships: taking out the top round where it runs round a vertical round that stays (the box's outer corners) sends the points to the sharp corner and opens the wall top — those points belong on the arc where the vertical round meets the top |
| Mesh import: big storage-unit exports (SolidWorks, 20k+ triangles) | The storage unit matches its mesh now (v0.18.0), with all 30 rounded and bevelled edges and its countersunk holes as steps, but it takes about 55 s instead of 25: each round of making an off face into facets is a whole build and check, and it takes three or four | Find every off face in one check (a wrong face nearby hides some); check only the faces near what changed; then the base as a box with its compartments cut down into it |
| Mesh import: very finely cut CAD meshes | They now come back as solids, but slowly (about 2 minutes for 150k triangles, most of it in region merging), their fillets stay part of the solid, and freeform corner blends come in as facets | Decimate flat regions before merging; extract fillets on the coarse base; curved patches for corner blends |
| Mesh import: big freeform areas on CAD parts | Turned ones are done (v0.19.0: the inlet and the holder come back as a revolve). What's left is shapes drawn from two outlines: the boat cleat's arched bar is its side outline pushed across, cut by its top outline pushed down, then rounded — it still comes in as a mesh | Rebuild a part as two outlines intersected (side and top view, each one sketch), the rounds put back as fillet steps, checked against the mesh; lofts through sections for what that doesn't cover |
| Mesh import: curvature-continuous rounds | A round that isn't a circle in section (the pinning tray's pocket rims: a smooth blend that eases into the faces) is found as freeform, so the tray comes in as a closed solid of facets with no steps | Recognise conic / G2 blends as their own kind of step, or as a fillet within a few percent |
| Mesh import: a thread a little unlike DadCAD's | The threaded nut's M32.5 × 2 comes back as a tapped hole and a thread step, but built from them the nut is 7% lighter than the mesh: the thread step's profile or start doesn't match the file's, and only its building is checked, not its shape | Check a thread step against the mesh's thread (its depth and profile), and fit the profile when it differs |
| Mesh import: big sculpted meshes | Smooth patches cover modest freeform areas; heavily sculpted or scanned meshes still stay meshes (patching them would take too long on a phone) | Patch in a background pass after the import, region by region |
| Mesh import: STLs cut by SMLib, finely | A rounded box cut at 0.002 mm (133k triangles) now comes back as a solid (v0.17.7), but SMLib's fans of needle-thin facets at its corner balls split its rounds into extra faces, so they don't come back as fillet steps (OpenCascade's cut of the same box does) | Collapse the needle-thin fans before finding faces |
| Photo lens correction without paper | The lens's bulge is measured from the paper's edges, so a photo with only a ruler isn't corrected | A *Lens* slider (or straight-line picks) in the photo tool |

## Kernel improvements

[WASMLib](https://github.com/au12/WASMLib) (NVIDIA's SMLib, built from source) has been DadCAD's geometry kernel since
v0.16.0, and since v0.17.0 the only one in the app: OpenCascade is gone. Speed work goes into SMLib's own source in
WASMLib (`smlib/`), measured with `node bench/run.mjs` before and after ([docs/kernel.md](docs/kernel.md)).

### Faster

Where OpenCascade is still quicker, most noticeable first. (v0.17.0 took a bolt's thread from 561 ms to 34 — three
times quicker than OpenCascade — and the two below part of the way.)

| # | What | Where it stands | Direction |
|---|---|---|---|
| 1 | **Shells** | Shelling a filleted box takes 183 ms against OpenCascade's 53 (3.5×; 220 before v0.17.0 worked out edges on cylinders, cones and balls directly — a box with a boss shells in 88 ms, quicker than OpenCascade). Replayed natively, what's left is merging the offset pieces with a boolean (about 30%), evaluating the fillets' B-spline surfaces (about 28%) and tracing edges onto them | Analytic line/quadric intersections in the merge; trim curves on the offset of a cylinder or ball (still a cylinder or ball) in closed form before they're turned into B-splines |
| 2 | **One boolean with many tools** | 48 holes cut in one boolean: 149 ms against 86 (1.7×; 217 before each cylinder was made once and copied). What's left is intersecting each cylinder with the plate's faces and tracing the circles onto the flat ones | Drop a circle onto a plane in closed form, as v0.17.0 does onto cylinders |
| 3 | **Volume and area of big imported solids** | SMLib integrates them slowly: 2.1 s for the volume of a 248-face solid rebuilt from a mesh (0.7 s even at 10% accuracy), 3 s for its area, against 0.1 s to fillet an edge of it. Fillet and chamfer checks no longer ask (v0.17.7: they check the topology), but a mesh import's volume check still does, twice a round | Replay `SmApiBrepComputeVolume` natively under callgrind; for faces made from a mesh, integrate their analytic surfaces (planes, cylinders…) directly instead of as NURBS |

### Left over from dropping OpenCascade

OpenCascade left the app in v0.17.0. What it handled that DadCAD still can't:

| What | Today | Direction |
|---|---|---|
| **Old free-form bodies** | A part rebuilt from an organic mesh before v0.17 (smooth fitted patches sewn to flat facets) was held together by OpenCascade with edges up to a tenth of a millimetre apart; SMLib won't close it, so that step says it can't be opened (v0.16 couldn't open it either). Re-importing the mesh rebuilds it | Read each patch's own trim curves (the BRep keeps them) and make the face from those, or refit the patch to its edges |
| **Tori from STEP files** | A torus comes back as the same surface turned about its axis: the same shape, but face info calls it a turned surface, and tools that look for a torus don't see one | Have WASMLib's `withAnalytics` recognise a torus |
| **Folded triangles in exported threads** | The view samples a thread on a grid (v0.17.1), but STL and 3MF exports still use the kernel's mesher, which folds a few percent of a thread's triangles back on themselves at export quality, by up to 0.03 mm. Slicers usually cope, but the file isn't clean | Grid-sample the flank for exports too, and mesh the faces beside it to the grid's edge so the file stays watertight |
| **STEP files with unusual entities** | A file using a surface or curve type the reader doesn't know is refused, naming it (OpenCascade read a few more) | Add each one when a real file needs it |

### What SMLib doesn't do yet

Things OpenCascade did in v0.15 that the kernel still can't (v0.16.1 closed the chamfers and off-path sweeps that were
here):

| What | Today | Direction |
|---|---|---|
| **Split Face results kept between sessions** | A body with Split Face lines can't be saved to the results cache, so it's rebuilt when the part opens (slower to open, nothing lost) | Save the lines' curves alongside the body |
| **Each curved edge split to its own size** | SMLib splits a body's edges by one angle (it ignores the chord height on edges), so since v0.16.2 DadCAD picks the angle that keeps the body's biggest curve as accurate as its surfaces, and small curves on the same body get split finer than they need: a 60 mm disc with 12 pins draws in 100 ms instead of 65 | Pass the chord height to the edge split in SMLib's own source (`ConvertToPolyBrep`, `TessellateBoundaries`), so each edge is split by its own radius; then go back to the plain angle in `curveDeg` |
| **A fillet over a ball's pole** | SMLib can't round an edge that runs over the point at a ball's top or bottom where its surface's angles meet. DadCAD's balls are made turned so the planes people cut on miss their poles (v0.16.4), but a cut through a pole on purpose (a plane tilted to hit it), or a ball from a STEP file, still fails there | Find where SMLib's fillet tracing gives up at the pole (replay natively) and fix it in WASMLib's `smlib/` |

## Next up

The strongest ideas from the November 2026 research pass, ranked. Each one goes after a problem that comes up
again and again in design guides and forums, and none of them is something a slicer can fix after the fact.

| # | Idea | The problem it solves | Shape of it |
|---|---|---|---|
| 1 | **Test-print a feature** (fit coupons and tolerance ladders) | The biggest frustration in every thread: hours of printing between iterations, and a whole part reprinted because one clip or hole was wrong | Select a feature (or drag a box round an area) → *Test print*: DadCAD cuts out just that region with a thin base, in the orientation the real part prints, and exports it. Optional **ladder**: 3–5 copies side by side at −0.1 … +0.2 mm offsets, each engraved with its value; whichever fits, tap it and the offset goes into the design |
| 2 | **My printer: calibration gauge** | Export can now adjust every round hole and thread by one measured amount each — but how much a hole shrinks depends on its size, the material and whether it prints sideways | Settings → *My printer* prints a small gauge (holes and pegs 2–12 mm, vertical and sideways, labelled); you type what you measured, or tap the smallest peg that fit. DadCAD fits a curve per printer + material and uses it in place of the single number — for holes, inserts, nut traps, fits and threads. Profiles per material / nozzle, picked when exporting |
| 3 | **Fixes from the thin-wall check** | Inspect → *Thin walls & details* now finds walls too thin, one-line walls and gaps that will close — but leaves the fixing to you | Each finding offers a fix: thicken to 2 / 3 perimeters, deepen an engraving, widen a gap; also flag letter strokes too fine and heights that fall between layers |
| 4 | **Snap-fits that check the layers** | A snap-fit beam printed standing up snaps at a layer line the first time it's used | The snap-fit generator warns when its beam would bend across the layers, and offers the orientation that doesn't (uses the new load checks) |

## Ideas

Rough order within each group: most useful for printing first.

### On-model controls

The shapes ranked in v0.9.8 all shipped in v0.10.0. What's left from that comparison, roughly in order:

| Idea | Why it matters | Notes |
|---|---|---|
| Tap a line in a Parameters picture on the model too | The picture's lines and the model's shapes are the same sizes | Tapping a ring, band or tab's tag already types it; this would light up the matching line in the picture |
| A band for text wrapped round a cylinder | Its size and place read better as a band than an arrow along the axis | Reuses the knurl / thread band |
| Variable-radius fillets: a ball at each end | Both radii on the model | The second radius is only in Parameters today |
| A wall caliper for a tube | Some people think in wall thickness, not inner Ø | An option beside the inner ring |
| A Cut / Join chip beside Extrude's tag | Switching one is a trip to Parameters today | Small; the Auto choice is usually right |

### Snapping

v0.13.0 rebuilt sketch snapping and v0.15.0 added its follow-ups (see Shipped). What's left:

| Idea | Why it matters | Notes |
|---|---|---|
| Line up a joined shape by its own corners | A box joined onto a part lines up only by its middle while it's moved, because its corners are part of the body by then | Mesh the placed shape on its own for the drag (the quick-preview tool shape is already there) |
| Snap turning to other bodies | Turning with Move steps by the angle step only; squaring a part up to another means typing | Snap the angle where one of its edges runs parallel to another body's edge |
| Tangent to a spline | Points stay on splines, but a line can't be kept touching one smoothly | A tangent rule in the sketch solver: the curve's direction where the point sits (it already solves where along the curve that is) |

### Fit, strength and printing tricks

| Idea | Why it matters | Notes |
|---|---|---|
| **Strength modifiers in 3MF** | Walls matter far more than infill (CNC Kitchen), and a boss or clip often wants more of both than the rest of the part | Mark a body or a region *strong*; the 3MF carries more walls / infill for just that region as a modifier (per-object settings that PrusaSlicer, Bambu Studio and OrcaSlicer read from their 3MFs) |
| **Sacrificial bridges and stepped counterbores** | A counterbore or hole in a ceiling (printed upside down) needs support — or a trick most people don't know | New Avoid-supports fixes: a one-layer sacrificial bridge you drill out, or the stepped-bridge counterbore (two one-layer steps of crossing bridges) that needs no clean-up at all |
| **Mouse ears** | Thin corners lift; a full brim is a chore to clean off | One tap adds small one-layer discs under sharp corners that touch the bed, easy to snap off |
| **Measure with digital calipers** | Measuring the real thing is half of every repair or mount | Make sure a Bluetooth caliper in keyboard (HID) mode types straight into the size box on every device — DadCAD's own keypad mustn't block it. Later, Web Bluetooth for calipers that stream values (Chrome on desktop and Android; iOS Safari has no Web Bluetooth) |

### Modeling

| Idea | Why it matters | Notes |
|---|---|---|
| Quick previews for the remaining steps | Fillet, chamfer, shell, draft, thread and knurl drags still rebuild exactly every step | These change faces rather than combine solids, so a mesh boolean can't stand in; the knurl and thread bands could show the quick-look lines while dragging |
| Faster drawing of faces with many holes | Turning the exact part into triangles is a big part of a rebuild on a plate with many holes, nearly all of it on the two faces the holes go through (measured on OpenCascade: 963 of 1,490 ms with 192 holes; SMLib's mesher is a little quicker) | Triangulate flat faces ourselves (as thread flanks already are) instead of the kernel's mesher |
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
| Linked (parametric) sketch offsets | Offsets that resize with the original | Today offsets stay parallel but don't share one driving value |
| Ellipses as exact curves, tangent to lines and circles, trimmed in pieces | Ellipses are eight close Bézier pieces (a few millionths of their size off); Tangent, Break and partial Trim don't know them | Rational curves through the kernel's `bezier`; a tangent rule on the ellipse's own frame |
| Break and Trim that cut a circle or spline in pieces | Break takes lines and arcs; Trim takes a whole circle away | Circle → two arcs between the nearest crossings, as a spline's range already does |
| Tangent to a spline or ellipse | A line leaving a curve smoothly | A tangent rule on Bézier spans (the curve's derivative at the point's place along it) |
| Edge tracing from the photo | Turn a high-contrast outline straight into sketch geometry | Contour detection → spline fit; always editable afterwards |

### Printing

| Idea | Why it matters | Notes |
|---|---|---|
| Flush multi-colour text and logos | Text inlaid flush in another colour — on the bed face or the top — is one of the most asked-for prints | Text / imported SVG as its own body sunk flush to a depth in whole layers, exported as a separate coloured part of the same 3MF object |
| Image → relief or lithophane | Photo gifts are a favourite first print | Image to height map on a flat or curved panel; lithophane with frame and stand |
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
| Make a variable from the keypad | Variables are found only in Settings, the search or the bottom of Bodies & Sketches; the moment you want one is while typing a size | A *＋ Variable* key on the keypad: names the value you're typing and puts the name in its place |
| A count and spacing in the Hole tool | A row of holes is one tap per hole today, and exact positions need the move dot | Until patterns take features: *Count* and *Spacing* (or a grid) right in Hole |

## Deferred

| Idea | Deferred because | Revisit when |
|---|---|---|
| Running real OpenSCAD (its WebAssembly build) for files DadCAD can't make itself (BOSL2 and other libraries, unusual `minkowski()` sums) | OpenSCAD is GPL and DadCAD is MIT, and it adds 10–15 MB to an app that works offline; `hull()`, `offset()`, `text()`, `minkowski()` and `resize()` are native since v0.11.1–v0.11.2 | People bring files that need them; or as a separate, downloaded-on-demand add-on |
| Slicer hand-off (open in OrcaSlicer / Bambu Studio / PrusaSlicer, send to OctoPrint / Moonraker / Bambu) | Printers need G-code, which means slicing; doing it well needs a slicer in the container plus printer profiles. Not the priority for v0.3 | After v0.3 — start with "open in slicer" links before any direct-to-printer printing |
| Plate arrangement in Print check | Bundled with the slicer hand-off work (the bed size is a setting now, used by the export check and *Fit to bed*) | Alongside the slicer hand-off |
| Guided tutorials | Built, but every change to the tools means re-checking and re-recording them, which slows everything else down; paused (greyed out, *Coming soon*) while the rest of DadCAD settles | When the tools and layout are stable |
| Sketch solver: following the answer in small steps from where the sketch is (continuation) when a solve gets stuck | Built and measured on ~5,000 test solves (random sketches, constraints added one at a time, shaken known answers, big dimension edits): it never rescued one that the other fallbacks didn't, and it doubled the time to report a clash. Solves that need part of the sketch flipped over (the mirror-image answer) still fail, and this doesn't reach them either | A real sketch that should solve and doesn't — then try a path that lets a line turn through 180° |
| Multithreaded OpenCascade (its threaded build, on the phone's other cores) | Measured in November 2026 on DadCAD's 13 benchmark parts: rebuilds were no faster with threads on (192-hole plate 1,069 → 1,071 ms) and some slower (a box with every edge filleted 120 → 182 ms). replicad meshes on one thread whatever OpenCascade could do, and a face with many holes can't be split across cores. Fine STL/3MF exports were 1.1–1.7× faster, but not enough for two server headers, a 22 MB kernel swapped in every offline cache and a fallback for plain-HTTP setups | Moot since v0.16.0 (SMLib is the kernel; OpenCascade only reads imports). For SMLib: when exports become the slow part people notice |
| SMLib: several tools in one boolean (WASMLib's `mergeDisjoint`, behind `DADCAD_WASMLIB_MANY=1`) | Built and measured in November 2026: it works, but 48 holes cut in one boolean took 220–290 ms against 161–170 ms one at a time, and batches of 2–16 were no better. SMLib's cost is each intersection (imprinting every circle and dropping it onto its cylinder: ~60%), not each boolean, so batching saves nothing | SMLib's imprinting gets quicker (WASMLib's derivative patch already made each one cheaper — not enough to change the order); re-measure with `DADCAD_WASMLIB_MANY=1 node bench/run.mjs --kernels wasmlib` |
| Jointed assemblies (joints, motion, mates) | A second product's worth of work; Move plus print-in-place hinges cover most printing needs | When multi-part mechanisms come up often |

## Shipped

| Idea | Version |
|---|---|
| Sketch Select: double-click / double-tap a line, circle or arc to open its dimension on the keypad (its size, which becomes a dimension, when it has none) | v0.20.1 |
| The sketch overhaul: every shape variant (centerline, midpoint line, Line + arc; 3-point, 3-point centre rectangles and parallelograms; 2-point, 3-point, 2- and 3-tangent circles; tangent and centre arcs; polygons by their flats or one side; slots by overall length, from the middle, 3-point and centre arc slots; ellipses whole or part; control-point splines), Extend, Break and sketch Chamfer, the 12 constraints as tools; desktop: one row of family buttons showing each family's last-used shape, the rest in a list off it, Photo before More, the switches by Finish; phone: Constrain · Dimension · Draw · Modify · More menus, back to Select after each job, long-press to keep a tool on, ✕ puts the tool down | v0.20.0 |
| Mesh import: rounds that meet in a ball or run on round a corner fillet come off together (corner fillet back on first); a wall's flat top rounded both sides found again; seams only stitched onto their own face; SMLib-cut meshes (a turned cap as a revolve, a finely cut rounded box as a solid); fillets and chamfers on big parts checked from their topology instead of their volume (2 s → a few ms); edge picking on big parts skips far-off edges; face finding a fifth quicker. The storage unit 46 → 27 s, 442 → 268 faces, 12 → 26 edges as steps | v0.17.7 |
| Mesh import: a review before it goes in (mesh shaded by steps / faces / facets, spots off the mesh in red), a tolerance slider, and steps / plain solid / mesh; the rebuilt part checked against the mesh's surface (faces that are off rebuilt from facets, steps that move it left in the solid); countersunk holes with a chamfered back edge as Hole steps; open patches rebuilt as facets; hopeless solids given up on before stitching (inlet 259 → 8 s) | v0.18.0 |
| Turned parts import as one profile sketch (lines, arcs, splines) revolved round the axis, threads as steps — threads found from the outline's zigzag where the finder misses them; revolved cylinders, cones and balls report as such to every tool (Thread on a revolved shaft works); no false thread warning with clearance | v0.19.0 |
| Imported parts' fillets checked on the solid as the timeline reads it back, and balls keep their file's frame: the storage unit's bump rounds build in the app (were failed steps) | v0.17.8 |
| Tap anywhere outside the timeline to put it away while every step shows; rolled back, only its button hides it | v0.17.6 |
| Automatic framing that keeps up: zooms back in on a shrinking preview before Confirm, Confirm stays on the new work (no Fit all), slides before it zooms, panels / keypad / turning the phone make room and give it back | v0.19.1 |
| Lofts untwisted: outlines matched corner to corner, or cut on rays through every sketch's corners (OpenCascade's polar method), wound the same way, before WASMLib skins them | v0.17.5 |
| Drag the view cube to turn the view (a tap still jumps to a view) | v0.17.4 |
| "Round / Bevel all edges" from a body's menu: Confirm counts a whole body (or faces) as the pick, not only edges | v0.17.3 |
| Revolve across the axis: the shape is cut at the axis and folded (all the way round) or each side swept and joined (part way); a ring's hollow cut out | v0.17.2 |
| Threads drawn smoothly (no stripes, no line down the crest) and several times sooner: big twisted faces sampled on a grid for the view, in WASMLib | v0.17.1 |
| OpenCascade out of the app (23 MB less to download and cache): mesh import rebuilds solids on WASMLib; older projects' rebuilt bodies read without it and kept as STEP; STEP assemblies, offset surfaces, and files that don't quite close read by DadCAD; a bolt's thread, many holes in one boolean and shells faster | v0.17.0 |
| Every edge of a notch cut in a ball rounds: balls made turned, and two fillet bugs fixed in WASMLib's SMLib (a fillet surface not run on past an edge's start; a seam at a fillet's end) | v0.16.4 |
| An arc the kernel split at a ball's pole picks, lights up and measures as one edge | v0.16.3 |
| Curved edges drawn and exported to the chord height again (the new kernel split them by angle alone: a selected arc lit up as a polygon) | v0.16.2 |
| The new kernel's gaps closed: two-distance chamfers on curved edges and in inside corners (built as a solid swept or lofted along the edge, then cut off or added on), and a profile drawn off the path swept along a spline | v0.16.1 |
| WASMLib (SMLib built from source, Apache-2.0) as the geometry kernel: a third the size of OpenCascade, ahead on knurls, text, gears, nuts and meshing; STEP read by DadCAD itself; sweeps along paths of lines, arcs and splines with mitred corners; smooth edge chains rounded whole; OpenCascade loaded only for imports | v0.16.0 |
| Snapping follow-ups: moving bodies (and placed shapes and holes) line up with other bodies' corners, centers and edge middles; points snap along splines and stay on them as they're reshaped; Tab (or holding still on a phone) steps through snaps on one spot; a magnifier beside the finger on phones | v0.15.0 |
| Quick previews while dragging: cuts, joins, holes, patterns, Combine and text follow your finger on the drawn meshes (Manifold), the exact part built when you let go | v0.14.0 |
| The view stops drawing when nothing moves; an edit sends only the parts that changed (less battery, faster edits) | v0.13.2 |
| A Snap button to hold on a phone (Alt for touch): nothing snaps while it's held, sketching and placing on a face | v0.13.1 |
| Snapping rebuilt: intersections, quadrants, tangents, parallel / perpendicular to any line, 15° steps, lining up with points and along extensions (dashed guides), equal lengths and sizes, squares, sizes rounded from the shape's start, the part's edges and projected points, snaps that hold steady, Alt to place freely, a Snap button in the sketch toolbar, and snapping when placing holes, shapes and text on a face | v0.13.0 |
| Mesh import: a second pass takes fillets left in the rebuilt solid off it and puts them back as steps; rounds meeting along a seam come out; smooth patches reused across builds | v0.12.2 |
| Mesh import: mixed-direction parts as a main body plus pieces, fillets extended along their face, ball caps, about twice as fast on big exports | v0.12.1 |
| Mesh import rebuilds parts as the steps that made them: sketches and extrusions (with pockets and chamfers) or a revolve; tapped holes; whole tori from sliced meshes; run-out threads | v0.12.0 |
| Fine CAD meshes (FreeCAD exports) rebuilt as solids; keep-as-mesh 3× faster for big meshes | v0.11.3 |
| OpenSCAD `minkowski()` (exact with a sphere or an upright cylinder, and for convex shapes) and `resize()` made natively | v0.11.2 |
| OpenSCAD `offset()`, `text()` and `hull()` made natively (exact arcs and round faces where the hull allows) | v0.11.1 |
| OpenSCAD import: DadCAD's own interpreter runs the file and the kernel builds real solids; its Customizer becomes the step's sliders, menus and switches | v0.11.0 |
| On-model controls shaped like what they change: rings for every diameter, a band for knurls and threads, a ball on the rounding for fillets and chamfers (sketch corners too), − n + chips for counts, a grip on the last copy of a pattern, tabs on planes (Mirror, Split, offset plane, Section), a caliper for Shell, arcs for Revolve, Draft, Teardrop and circular patterns, corner grips for Text and Scale; pictures in Parameters for Knurl, Thread, Gear, Hinge and Snap-fit; a touch test for every control | v0.10.0 |
| One layout for every on-model control (arrows slide clear with a leader, finger-sized targets, tags clear of controls and buttons); the Hole tool shows Ø and depth on the model and the rest as a picture in Parameters | v0.9.8 |
| A beta-test pass over every tool: long-press menus, Confirm with nothing picked, undo after reload, unit maths, shell / thread / fillet robustness, hangs and crashes on odd values and files, the phone action bar and Parameters sheet, landscape keypad, Mirror plane and Revolve axis on the model, shortcuts list, new-failure notices | v0.9.7 |
| Deleted construction geometry kept for what's built on it; Restore, and Restore what it's built on for failing steps | v0.9.6 |
| On a phone, closing Parameters opens the keypad on the tool's first size tag | v0.9.5 |
| Parameters open with each tool; on a phone a tap on the model tucks them into the sliders button | v0.9.4 |
| View cube highlights the face, edge or corner a click will use | v0.9.3 |
| Orbit setting: Object Oriented (round what you grab) or Classic (round the middle of the view) | v0.9.2 |
| Thread Tolerance Adjustment in the export's printer adjustment (renamed *Automatically Adjust Tolerances for My Printer*) | v0.9.1 |
| Export check (closed, overlaps, thin walls, supports, size, bed fit, tiny text) with fixes; layer lines and pull / bend / twist loads checked against them, with strength in best orientation; Paint and multi-colour 3MF (colour groups plus PrusaSlicer / Bambu / Orca paint); dovetail keys, screws into inserts and Fit to bed across a split; lobed, square and block-magnet holes; Avoid supports redone, with pillars, 45° slopes and chamfered rounds; DXF / SVG in and out; Scale; the photo underlay finds the paper and corrects lens bulge; mesh import asks for units, keeps 3MF plate positions, patches freeform areas and finds pockets, slots and unequal chamfers; Split Face lines kept by pattern and mirror copies; tests in CI | v0.9.0 |
| Constraint badges for every constraint (tap to see what it does and remove it), drag to connect, "why won't this move?", Disconnect, clash and repeat checks; named snaps and snapping to the model's holes, corners, edge midpoints and face centers; sizes of what's selected; Extrude on Auto; fillets and chamfers next to earlier ones; the keypad's Next key and the view keeping the value in sight; a camera that frames the work, orbit round what you grab; double-click to look square-on; deleting a sketch keeps its bodies | v0.8.1 |
| Fit calibration at export (widen every round hole by a measured amount); thin walls & details check; Round for printing; crush-rib, hex-press, self-tap, magnet, bearing, dowel and slot holes; pegs or dowel holes across a split; embedded hardware with a print pause in the 3MF; reference (non-printing) bodies; a hardware and board library; a version stamp; sketch constraint status (fixed geometry green, how many ways it can still move) | v0.8.0 |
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
