# DadCAD roadmap

Where DadCAD is heading: what's next, ideas waiting their turn, ones deliberately put off, and what has shipped.
Every idea is judged against one goal — **get from an idea to a physical print as fast as possible, on whatever
device is closest.**

How to read it:

- **[Next up](#next-up)** — the ranked short list for the next few releases.
- **[Mesh import](#mesh-import)** — its own section: where it stands, what holds it back, and the plan.
- **[Ideas](#ideas)** — worth doing; not scheduled. New ideas land here first, most useful first in each group.
- **[To fix](#to-fix)** — things that don't work well enough today.
- **[Kernel improvements](#kernel-improvements)** — work on the geometry kernel itself.
- **[Deferred](#deferred)** — decided against *for now*, with the reason, so it isn't argued again from scratch.
- **[Shipped](#shipped)** — what's been released from this list. The detail of every release is in
  [CHANGELOG.md](CHANGELOG.md).

Last updated: after v0.27.0, with the kernel's near-flush booleans and the spring guide block traced (28 November 2026).

---

## Next up

Ranked. The first is the mesh import plan's next move (v0.21 made it feel instant, v0.22 gave it sketches worth
having, v0.23 the rounds and repeats of printed brackets); the rest are small jobs that remove daily friction, then the
printing ideas from the November 2026 research pass.

| # | Idea | The problem it solves | Shape of it |
|---|---|---|---|
| 1 | **Rounds that meet at every corner, then a wider test set** | Four of Adam's six printed brackets come back without sketches: their rounds run into one another at every corner, and the ones that stay in the solid where they meet keep the base a solid (see [Known cases](#known-cases)) | Take a corner's rounds off as one cluster even when one of them runs along the others; then [How it's measured](#how-its-measured) (the there-and-back set and thirty downloads) and plan step 7 measured against it |
| 2 | **Open with DadCAD** | Dropping, pasting and sharing an export are in; on a phone, a file still has to be picked from inside DadCAD | Register the installed app for STL / 3MF / STEP / OBJ / SCAD and as a share target on Android. See [Files in and out](#files-in-and-out) |
| 3 | **Test-print a feature** (fit coupons and tolerance ladders) | The biggest frustration in every thread: hours of printing between iterations, and a whole part reprinted because one clip or hole was wrong | Select a feature (or drag a box round an area) → *Test print*: DadCAD cuts out just that region with a thin base, in the orientation the real part prints, and exports it. Optional **ladder**: 3–5 copies side by side at −0.1 … +0.2 mm offsets, each engraved with its value; whichever fits, tap it and the offset goes into the design |
| 4 | **My printer: calibration gauge** | Export can adjust every round hole and thread by one measured amount each — but how much a hole shrinks depends on its size, the material and whether it prints sideways | Settings → *My printer* prints a small gauge (holes and pegs 2–12 mm, vertical and sideways, labelled); you type what you measured, or tap the smallest peg that fit. DadCAD fits a curve per printer + material and uses it in place of the single number — for holes, inserts, nut traps, fits and threads. Profiles per material / nozzle, picked when exporting |
| 5 | **Fixes from the thin-wall check** | Inspect → *Thin walls & details* finds walls too thin, one-line walls and gaps that will fuse — but leaves the fixing to you | Each finding offers a fix: thicken to 2 / 3 perimeters, deepen an engraving, widen a gap; also flag letter strokes too fine and heights that fall between layers |
| 6 | **Snap-fits that check the layers** | A snap-fit beam printed standing up snaps at a layer line the first time it's used | The snap-fit generator warns when its beam would bend across the layers, and offers the orientation that doesn't (uses the load checks) |

---

## Mesh import

The aim: drop in any realistic STL or 3MF and get back the steps a person would have used to make it — quickly enough
to feel instant, right enough to trust. Only general improvements belong here: nothing that fixes one file.

### Where it stands

The last numbers measured for each part (release notes v0.17.0 – v0.24.0; Node, one laptop core,
`node bench/meshimport.mjs`). A phone is slower. Since v0.21 the mesh is on screen at once and can be brought in at any
moment, so these are the times until the *steps* are ready, not times anyone has to wait.

| Part | Time | Comes back as |
|---|---|---|
| USB-C insert (812 triangles) | 0.4–0.6 s | 4 sketches pushed out (fully defined since v0.22), 4 fillets, 2 M2.5 clearance holes |
| Desk clamp (26k) | 6.6–7.7 s | 4 sketches (fully defined since v0.22), 10 fillets, a tapped M22 × 2 hole |
| Turned inlet / funnel holder, with threads | 4 s / 8 s | One profile sketch spun round its axis, threads as steps |
| Adam's MoonSwatch pusher (`moonswatch-pusher`, 1k: two shapes stacked, never joined, a crack under its floor, 32-sided rounds on a 5 mm part) | 0.6 s | One profile sketch spun round, fully defined (Ø5 / Ø4.5 × 2.9); *Solid*: nine true faces. An empty solid before v0.24 |
| Adam's L-bracket with a gusset (`bracket3`, 6.8k) | 2.1 s (8.8 s before v0.23) | Two sketches pushed out, its rounds as fillet steps, eight counterbored holes as two Hole steps each a 2 × 2 grid |
| The same with chamfered holes (`bracket1.5`, 8.3k) | 6 s (10.8 s) | Sketches with cuts, its rounds and chamfers as steps, its holes as two Hole steps each a 2 × 2 grid |
| Brackets whose rounds meet at every corner (`Bracket2`, `Bracket8`, `bracket4`, `bracket-med`, 7–21k) | 10–49 s (13–52 s) | A solid with its holes and some rounds as steps; `Bracket2`'s solid wouldn't open before v0.23 |
| SolidWorks storage unit (23k) | 39–44 s (the plain solid at 27 s; 68 s before v0.21 on the same machine); v0.23's test machine 28.7 → 26.9 s | An imported solid with 30 rounded and bevelled edges and 4 countersunk holes as steps — no sketches |
| Rounded box cut finely by SMLib (45k, flat faces two triangles each) | 3.8 s | One sketch pushed up, all 12 rounds as one fillet step (a mesh before v0.21) |
| Rounded box cut very finely (118k) | 11 s | A 26-face solid |
| Very fine CAD export (150k) | about 2 min | A solid; fillets stay part of it |
| Sculpted or scanned shapes | seconds | Stays a mesh |
| v0.27's fifty downloads (printer, robot, keyboard and fastener parts, 0.7–16k) | 0.3–86 s, about 670 s in all (805 s before) | 9 as sketches (8 before), 34 as solids — most with rounds, bevels and holes as steps — and 7 as meshes (11, and two more that were half sheet) |
| …still meshes: Nevermore filter lid, FreeCAD quadruped tibia, Framework case cover, trimesh idler riser | 4–23 s | A shell left open at a corner (a rim's round meeting cylinders; an edge curve that can't be made) |
| …Adafruit 8-way switch | 19 s | Many shells: its bodies cross one another |
| …NASA ISS part (1,354 faces, many pieces) | 21 s | A mesh since v0.27: read back, most of its pieces didn't close into solids (before, it came in as sheets that looked like a solid) |
| …Prusa z-axis top (two parts in one file) | 10 s | A plain solid of both parts; with some faces as facets one part didn't close when read back |
| …Voron design cube | 5.5 s | A 686-face solid; its bevels are found but only 1 goes back on as a step (9 before, as rounds that weren't) |
| …a bevel step that adds instead of removes (trimesh angle block), a tree whose cut of a STEP piece gives the wrong volume (Voron hinge), a sketch arc refused (Prusa fs-lever), countersinks 2.9° off their holes' axes | — | Open, each seen once; not yet traced |

**What's solid.** Every result is built with DadCAD's own steps and measured against the mesh's surface before it's
offered, so it's never quietly wrong. Simple pushed-up parts and turned parts come back properly editable in seconds.
Threads come back as real sizes. The review shows what was found before anything goes in.

**What holds it back**, biggest first:

1. **Most real downloads still come back without sketches.** The test set is 74 real downloads since v0.27
   (`tests/corpus`, fetched by `node scripts/corpus.mjs`: SolidWorks, Onshape, Fusion, FreeCAD, Inventor, OpenSCAD,
   Blender, KiCad and Tinkercad parts, STL, 3MF and OBJ) beside the six in the repo. Of the 74, sixteen come back as
   sketches, forty-six as solids with steps or as plain solids, twelve as meshes (see [Known cases](#known-cases)).
   On v0.27's fifty the cause was counted: about eighteen fail in SMLib's booleans on faces that *almost* lie on one
   another (below; exactly flush ones work), and about fourteen have more than 200 faces, which the sketch finder
   doesn't try. Truing a part that's a hair off square and truing the sections (v0.27) removed two sources of
   almost-flush faces; the kernel fix is what's left.
2. **Sketches are found last.** The part is stitched together face by face into a solid first, and only then read for
   sketches. One round that won't come off, or one face that won't stitch, and the base stays an imported solid (the
   storage unit). Since v0.22 a piece that isn't a sketch comes in as a solid beside the sketches, but only once the
   stitching worked. Turned parts skip the stitching since v0.19.0 and are the quickest, most dependable path;
   pushed-up parts, which are most printed parts, don't yet.
3. **A round still rebuilds the whole solid.** Each build-and-check builds every face and puts every step back on: on
   the storage unit about 12 s a round, most of it reading the solid back and the fillets themselves (v0.21 took the
   kernel's volumes out, and the rounds from four to two).
4. **Only holes repeat as counts.** Since v0.23 a row, grid or ring of equal holes is one hole and a Repeat; pockets,
   bosses and rounds still come back with every position, and a mirrored part is a fully defined sketch with symmetry
   constraints, not half a sketch and a Mirror. DadCAD's Pattern and Mirror work on bodies, not on steps.

### The plan

Ranked by how much closer each gets to "magic" for the work it takes.

**A. Feel instant** — mostly interface, no new geometry.

| # | Idea | Shape of it |
|---|---|---|
| 1 | ✅ **See it at once, watch it fill in** (v0.21) | The mesh is on screen in under a second, in the main view rather than a window. Faces colour in as they're found; step chips appear as each one checks out. *Use it as it is* at any moment brings in the best result checked so far (the import already keeps one) |
| 2 | ✅ **Bring it in now, let the steps catch up** (v0.21) | The plain solid arrives in a few seconds and you carry on. When the steps and sketches are ready, a quiet chip offers to swap them in, as one undoable step, as long as nothing has been built on the import yet. Makes a 55-second import feel like a 5-second one |
| 3 | ✅ **Never work anything out twice** (v0.21) | The import's worker keeps the mesh as read, welded and repaired, and the faces it found. *Solid* ↔ *Steps* needs only the faces already found, not a fresh start; a new tolerance repeats only from finding faces. A finished result is remembered by the file's fingerprint, so the same file again is instant |
| 4 | ✅ **The same answer on every device** (v0.21) | Count attempts instead of seconds. A slow device takes longer (behind step 2, so nobody waits) and gets the same part |
| 5 | ✅ **A review you can question** (v0.21) | Tap a step chip and its faces light up; switch a step off to leave it in the solid; flip between the mesh and the rebuilt part; the red spots become a short list you tap to fly to, each with how far off it is. One plain line on top: "3 sketches, 14 steps, 2% left as facets." Tolerance moves under *More* — Auto is right nearly every time |

**B. Sketches worth having** — the heart of "proper reverse engineering".

| # | Idea | Shape of it |
|---|---|---|
| 6 | ✅ **Constraints and sizes on every recovered sketch** (v0.22) | Horizontal and vertical lines, tangent arcs, shared centres, equal sizes, symmetry; dimensions in round numbers wherever the mesh allows (40, not 39.9987 — fillets and holes already do this); the sketch's origin somewhere meaningful (the centre of symmetry, the main hole). The solver confirms the sketch is fully fixed and still gives the same shape; a constraint that clashes is dropped. Shares its workings with *Finish defining* under [Sketching](#sketching) |
| 7 | ⏸ **Pushed-up parts drawn straight from the mesh** ([deferred](#deferred) again in v0.23: on the brackets, what keeps the base a solid is rounds left in it, which this needs out too) | What turned parts do, for prisms. Once rounds and holes are taken out, if every face is a flat cap or an upright wall, slice the mesh at each level and draw the outline from the fitted walls — a flat wall is a line, a round wall an arc, corners where they cross. No stitching into a solid first. Build it with ordinary Extrude steps and check it against the mesh as now. A stubborn face then costs its own step, not the whole part. Face-by-face stitching stays as the fallback. To become the default it has to win on the test set (see [How it's measured](#how-its-measured)) |
| 8 | ✅ **Part of a tree beats none** (v0.22: once the part is stitched, up to three pieces come in as solids beside its sketches; before the stitching waits on step 7) | When a part isn't wholly one of the known kinds, still give its biggest pushed-up or turned body as sketches, and join the rest on as rebuilt pieces. Today one piece that doesn't fit sends everything back to an imported solid |
| 9 | ◐ **Read the intent** (v0.22: holes named and matched to the Hole tool's presets, Stand it square; v0.23: rows, grids and rings of holes as a count; other repeats, and half a sketch and a Mirror, [deferred](#deferred)) | Equal features in a row, grid or ring become one feature and a count; a symmetric part becomes half a sketch and a Mirror when that's shorter; holes are named for what they are and matched to the Hole tool's presets (M3 clearance, heat-set insert, counterbore for an M4 cap screw, a hex pocket as a nut trap). *Stand it square*, offered in the review: a part tilted for printing set flat, main faces on the axes |
| 10 | ✅ **Make this a step** (v0.22) | Tap a round or a hole still left in an imported solid → DadCAD tries just that one, checks it, and adds the step. Your tap is the hint it lacked; the check is the same as ever. The way out for whatever the import left behind |
| 10b | **Round numbers by how sure the mesh is** | A size rounded within what the mesh actually knows of it: a flat face's height to the mesh's own precision, a coarse round's size to its facets' sag. Today one slack from the tolerance does for both (see [Known cases](#known-cases)) |

**C. More kinds of step** — the open cases below, as kinds of shape rather than files.

| # | Idea | Shape of it |
|---|---|---|
| 11 | ⏸ **Two outlines crossed** ([deferred](#deferred)) | A side view pushed across, cut by a top view pushed down, then rounded (a boat cleat's arched bar). Each view is one sketch |
| 12 | ⏸ **Swept shapes** ([deferred](#deferred)) | One cross-section carried along a path — hooks, handles, tubes, a curled arm — as a sketch, a path and a Sweep |
| 13 | ◐ **Every kind of round** (v0.23: rounds the face finder split into strips put back together; rounds that ease into their faces taken as the fillet that fits best; rounds that run along others told from chains. Variable fillets and a round that has rounded a face away still open) | Variable fillets from other programs (a varying-radius ball rolled along the chain of thin cylinders); rounds that ease into their faces, taken as a fillet within a few percent; a round that has rounded a face away altogether |
| 14 | ◐ **Printed-part shapes by name** (v0.23: teardrop holes; gears, knurls and lettering [deferred](#deferred)) | Gear teeth as a Gear step, knurls, teardrop holes. Lettering and logos fenced off as detail, so the rest of the part still gets its steps |
| 15 | ⏸ **Threads checked by their shape** ([deferred](#deferred)) | A thread step is checked against the mesh's own thread (depth and profile), and its profile fitted when it differs — not just that it builds |
| 16 | ✅ **Freeform, without the wait** (v0.21: nobody waits for patches now, and big meshes are thinned) | Smooth patches fitted in the background after the import, region by region; meshes over 400,000 triangles thinned first instead of refused |

**D. Faster underneath** — cuts across all of the above.

| Idea | Shape of it |
|---|---|
| ✅ **Volume from triangles** (v0.21) | The check already meshes the rebuilt part finely to measure it against the mesh; take the volume from those triangles (milliseconds) instead of asking the kernel (about 2 s, twice a round) |
| ✅ **Find every off face in one check** (v0.21) | What hid them was rings of corner rounds going off one at a time: they go together now, and the surface check runs whether or not the volume held. Re-checking only near what changed is [deferred](#deferred) |
| ⏸ **Thin out flat regions before merging** ([deferred](#deferred)) | A very fine CAD mesh spends most of its two minutes merging regions of triangles that all lie on one plane |
| ✅ **Finding faces twice as fast** (v0.23) | Fitting stops as soon as a fit can't reach the tolerance, the normal equations are built without a closure per point, and a torus's spine is searched on a few dozen points first: bracket-med's faces in 6 s instead of 12 |
| ✅ **Fine SMLib exports read right** (v0.21) | Not fans after all: SMLib cuts a flat face into two triangles, which the face finder took for a strip of a curve. Two triangles that make a fair share of the part are a face now |
| ◐ **Try the ways side by side** (v0.21: a multi-part file's parts side by side; v0.23: the plain solid in a worker of its own beside the steps; the ways themselves [deferred](#deferred)) | On a device with cores to spare, the turned, straight-from-the-mesh and face-by-face ways each run in their own worker; the first to check out wins. A phone stays on one |

### Known cases

What's open today, and where in the plan it goes.

| Case | What goes wrong | Plan |
|---|---|---|
| Layers that only touch (the calibration cube, the Tinkercad tie clip) | A part that's layers along one direction, with notches in their sides (letters cut into a cube's faces), is built layer on layer, and SMLib's join of layers meeting face to face leaves them as separate solids (4 of them on the cube, half the volume) or fails outright; cutting the leftovers instead fails the same way. The tree's check catches it, so the part comes in as a solid with what it found as steps | Kernel (booleans of faces lying on one another) |
| Kept faces off the mesh (the Autodesk FDM test part, 15,700 triangles) | Its solid builds (908 faces), but a torus and some cones come out up to 1.5 mm off the mesh, the facets put in their place make a 3,247-face solid that takes two minutes to read back, and after about three minutes it comes in as the mesh. It used to hang in the STEP writer instead | 13, then a cap on how far a round of facets goes |
| A shell left open where fins meet (the Voron hotend mount) | Every face builds since v0.26.2 (a strip of floor went into the wrong face before), but a few edges at the fins' ends lie on one another without being stitched, so it comes in as the mesh | — |
| Quads cut coarse (the OrcaSlicer extruder idler OBJ) | Its rounds are cut into quads coarse enough to fit as flat faces: 1,084 "planes", and the solid won't close. Same kind as the Gridfinity cup | 10b, 13 |
| A screw thread test of two parts (Voron) | Comes in as a mesh: half its surface is thread flanks the thread finder doesn't take | 15 |
| Walls half a degree off upright (a Blender robot plate) | Blender's walls lean 0.5°: too much to be upright (0.07 mm over the wall), too little to be meant. Comes back as a 13-face solid with its holes as steps | — |
| Drafted walls (the Voron umbilical key) | Walls a degree or so off upright are found as planes, but a sketch pushed straight up can't make them, so the part comes back as an 18-face solid with no sketches. A draft taken off before the sketches are looked for, and put back as a Draft step, would do it | 7 |
| OpenSCAD's coarse rounds as flats (the Gridfinity cup, the Framework expansion card) | OpenSCAD and some exporters cut a round into a few flat facets; when they're coarse enough to fit as planes within the tolerance, they come back as planes, and the part as a solid of 255 or 59 faces rather than sketches and rounds | 10b, 13 |
| Pieces running several ways (the Prusa Raspberry Pi cover, the Voron Tap jig) | The sketches for the main body are found, but joining the pieces running other ways onto them fails in SMLib's booleans, so the base stays a solid (the jig with its chamfers and fillets as steps) | Kernel |
| Tinkercad freeform (a Thingiverse figure) | 1,690 small faces that stitch but can't be read back from STEP: it comes in as the mesh, as it should | 16 |
| Rounds that meet at every corner (v0.23's brackets) | `Bracket2`, `Bracket8`, `bracket4` and `bracket-med` have rounds on every edge, running into one another round easing corners. Most are found, but where a round runs along another one and both meet a third, the cluster at the corner is too big to take off as one, those rounds stay in the solid, and the base stays a solid: `Bracket2` comes back with its holes only (10 s), the others with some rounds as steps (21–49 s) | 13, then 7 |
| Small rounds that go on one at a time | `bracket3`'s thirteen 1.1 mm rounds fail as one fillet step and go on one by one: thirteen steps instead of one (v0.23 tries them together again after; SMLib still fails it) | Kernel |
| Rounds left in the base block its sketches | Some rounds still stay and keep the base an imported solid: one that has rounded a face away altogether (the phone holder's lip ends), the hook's curl, and on the storage unit every compartment but the first. On `wip/storage-sketches` all 84 of its rounds are found (28 on main); still open: taking a top round off where it runs round a vertical round that stays opens the wall top. *Make this a step* can't help: what the import can't find, a tap on it doesn't find either | 7, 13 |
| Make this a step on a big solid | About 8 s on the 377-face storage unit before anything's tried (reading its STEP takes 4.7 s of it, the solid's own faces 1 s); the next tap on the same import skips the reading | 7 |
| Make this a step on a solid with a thread or freeform faces | Refused: the solid would be rebuilt from its mesh, and those faces with it (the desk clamp's thread) | — |
| Big storage-unit exports (SolidWorks, 20k+ triangles) | Matches its mesh with all 30 rounded and bevelled edges and its countersunk holes as steps, in 39–44 s (two rounds of build and check); the plain solid can be brought in at 27 s | 7 |
| Variable fillets from other CAD | DadCAD's own come back; one made elsewhere is seen as many cylinders and stays in the solid | 13 |
| Rounds that ease into their faces | Since v0.23 a round found as a circle within a slack comes back as that fillet (the brackets' corners). A blend found as freeform (the pinning tray's pocket rims) still makes the tray a solid of facets with no steps | 13 |
| Very finely cut CAD meshes | Come back as solids, slowly (about 2 minutes for 150k triangles); fillets stay in the solid; freeform corner blends come in as facets | D, 16 |
| Stacked pieces the mesh join can't take | Since v0.24 pieces that overlap or touch are joined as meshes first. Where that can't be done (a piece that crosses itself, more than 48 crowded together) they're joined as solids instead, but their faces are found piece by piece: a pocket in one can be taken for a hole that would cut through the other (that step then fails its check and stays in the solid) | — |
| A shape left wholly inside another | Comes in as a hollow, as before v0.24: a hollow and a shape inside a shape differ only in which way their faces point, and that's the part of a file least to be trusted | — |
| Round numbers on a coarse mesh | Every size of a sketch is rounded within one slack, from the tolerance. On a coarse mesh (Auto 0.01 mm since v0.24) a flat face's height, which the mesh has exactly, is rounded as freely as a round's size, which it has only to its facets: the pusher's bore floor 0.37 → 0.35 mm | B, idea below |
| Shapes drawn from two outlines | The boat cleat's arched bar still comes in as a mesh | 11 |
| A thread a little unlike DadCAD's | The threaded nut's M32.5 × 2 comes back as a tapped hole and a thread step, but the built nut is 7% lighter than the mesh (the file isn't in the test set) | 15 |
| Gears, knurls and lettering | Stay part of the solid; on a part that's otherwise a sketch pushed up they keep it a solid | 14 |
| Big sculpted meshes | Smooth patches cover modest freeform areas; heavily sculpted or scanned meshes stay meshes | 16 |
| STLs cut extremely finely by SMLib | Cut at 0.002 mm (45k triangles) a rounded box comes back as a sketch and a fillet step since v0.21; cut at 0.0005 mm (240k) every face is found but not its rounds (its corner balls, 30k triangles each, touch through a sliver), a ball fails to build, and after 77 s it comes in as a mesh. Thinned first, it still does | 13 |

### How it's measured

- **There and back.** Every template and test part DadCAD can make is exported as an STL at three finenesses and
  imported again; it should come back as the same kinds of steps. The right answer is known, the supply is endless, and
  it runs on every push.
- **The corpus** (74 meshes since v0.27, 54 of them in `npm test corpus`; the slow ones by `node bench/meshimport.mjs`): real downloads held to what they gave, each built again from
  its steps as the timeline reads them, with STEP twins and parser cases; and **fuzzing** (`node bench/importfuzz.mjs`),
  run once for v0.26 with 32,000 broken files, to run again when a reader or the repairs change.
- **A wider set of real downloads** — thirty or more, spread across where they came from (Fusion, SolidWorks, FreeCAD,
  Onshape, OpenSCAD, Tinkercad — the last two cut rounds into a few dozen flats) and what they are (bracket, enclosure,
  knob, hook, bin, gear, threaded jar, clip), cut coarse and fine. Kept outside the repo where a licence needs it
  (`M2S_DIR` already points the benchmark at another folder).
- **One scoreboard per release**, on a laptop and a mid-range phone: seconds to a picture and to a finished part; how
  much of the surface came back as sketches and steps, as plain faces, as facets; the furthest it sits from the mesh.
- **Targets to aim at:** a picture in under a second; a typical part (under 30,000 triangles) ready to use in 5 s on a
  laptop and 15 s on a phone; four in five CAD exports in the set with their base as sketches.

---

## Ideas

### Files in and out

| Idea | Why it matters | Notes |
|---|---|---|
| **Open with DadCAD** | Double-click a download, or share it from the phone's Files app, and it opens | The installed app registers for `.dadcad` only today: add STL, 3MF, STEP, OBJ and SCAD, and become a share target on Android. (An iPhone can't hand files to an installed web app; there, the picker offers every file since v0.23.1) |
| **Export again** | Print, tweak, print again is the daily loop | One tap (and a shortcut) repeats the last export: same bodies, format and printer adjustment. Printed versions (v0.23) already keep what each export was |
| **A note on a printed version from the printer** | The note ("too tight") is typed when you're back at the part | From the share sheet's file name or a link in the 3MF, open DadCAD straight on that version's note |

### On a phone or tablet

| Idea | Why it matters | Notes |
|---|---|---|
| **Pick what's under your finger** | A small edge next to a face is hard to hit | Tap again, or hold still, to step through face → edge → body under the finger, as overlapping snaps already do in a sketch; the magnifier for small edges |
| **Pen draws, fingers move the view** | Apple Pencil and S Pen users expect it | A pen picks and draws precisely (no magnifier needed, a preview while it hovers); fingers always orbit, pan and zoom |
| **Two devices' changes merged** | When both changed a part, v0.23.1 asks which to keep (or keeps both side by side) — the work isn't lost, but it isn't combined either | Show the two timelines side by side and take steps from either; steps that only one side added go in without asking |
| **A history of each part on the server** | A version kept by mistake (*Keep this one*) or a part deleted can't be got back except from the trash folder | The server keeps the last few versions of each part (and deleted ones for 30 days); *Your parts → Versions* lists them by device and time. Pairs with the bin idea under [Everyday speed](#everyday-speed) |

### Everyday speed

| Idea | Why it matters | Notes |
|---|---|---|
| **Repeat the last tool** | Four fillets of different sizes are four trips to the action bar | Enter or Space on a desktop; an *Again* chip after Confirm on touch |
| **Box select in a sketch** | Picking twenty lines one at a time | Desktop: drag on empty space (left to right takes what's inside, right to left what it touches). Touch: long-press, then drag |
| **Timeline you can rearrange and read** | Steps can't be moved, and it's hard to see what a step made | Drag a step to move it (says what would break first); pointing at a step lights up what it made; *Fix next* walks through failed steps one at a time |
| **Isolate a body** | Working on one part of several means hiding the others one by one | *Isolate* in the body menu and a shortcut; again brings them back |
| **Search that does things** | Command search finds tools, not sizes or names | "fillet 2" or "hole m4" starts the tool with the size; search also finds steps, bodies and variables by name |
| **Say what's building** | The spinner doesn't say which step is slow | Over half a second, name the step being built and offer to stop it |
| **Your parts: search, sort, duplicate, bin** | The parts grid is a flat list, and Delete can't be undone | A search box, sort by recent or name, *Duplicate*, and a bin that keeps deleted parts for 30 days |
| **Hints that can't go stale** | Tutorials are paused because every change means recording them again | The first few times a tool opens, one line from the help text it already has. Nothing to re-record |

### Sketching

| Idea | Why it matters | Notes |
|---|---|---|
| **Finish defining** | A sketch that's nearly fixed leaves you hunting for the last loose corner | One tap proposes the dimensions and constraints that fix what's still free, shown for a yes before they go in. The workings exist since v0.22 (`core/define.ts`, which gives imported sketches their constraints and round sizes); this is the button and the preview |
| Linked (parametric) sketch offsets | Offsets that resize with the original | Today offsets stay parallel but don't share one driving value |
| Tangent to a spline or ellipse | A line leaving a curve smoothly | A tangent rule on the curve's direction where the point sits (the solver already knows where along the curve that is) |
| Ellipses as exact curves, trimmed in pieces | Ellipses are eight close Bézier pieces (a few millionths of their size off); Tangent, Break and partial Trim don't know them | Rational curves through the kernel's `bezier` |
| Break that cuts a circle; Trim and Break on an ellipse | Trim cuts circles, arcs, lines and splines in pieces since v0.25; Break still takes lines and arcs only, and Trim takes a whole ellipse away | Circle → two arcs at the tap; an ellipse's range as a part ellipse already has |
| Photo lens correction without paper | The lens's bulge is measured from the paper's edges, so a photo with only a ruler isn't corrected | A *Lens* slider (or straight-line picks) in the photo tool |

### Modeling

| Idea | Why it matters | Notes |
|---|---|---|
| Pattern features, not just bodies | Rows of slots, pockets and ribs are common in printed parts | Holes repeat in a row, grid or ring since v0.23 (the Hole tool's *Repeat*); the same for a cut or a boss — pattern a step across a face and keep it live in the timeline |
| Edge tracing: finer control | *Trace edges* (v0.23) takes the whole outline at one contrast | A threshold slider, tap to keep only the outline you want, and lines straightened to the paper's axes |
| Quick previews for the remaining steps | Fillet, chamfer, shell, draft, thread and knurl drags still rebuild exactly every step | These change faces rather than combine solids, so a mesh boolean can't stand in; the knurl and thread bands could show the quick-look lines while dragging |
| Faster drawing of faces with many holes | Turning the exact part into triangles is a big part of a rebuild on a plate with many holes | Triangulate flat faces ourselves (as thread flanks already are) instead of the kernel's mesher |
| Gridfinity bins and baseplates | Hugely popular storage system for printed organisers | A generator: grid size, height units, dividers, label tab, magnet holes |
| Multiboard / openGrid / Multiconnect mounts | The wall-storage systems everyone prints holders for | Add the snap or connector profile to the back of any body in one tap |
| Ribs, gussets and screw bosses | The everyday stiffening features of enclosures and brackets, fiddly to sketch each time | Draw a line on a face → rib; pick two faces → gusset; pick a point → boss with a pilot or insert hole and a fillet at the root |
| Vents and grilles | Every enclosure needs airflow or a speaker grille | Fill a sketch region on a face with slots, hexes or circles at a set bar width. (Not for saving plastic — holes add perimeters, so they usually add material and time) |
| Lid joints | A lid that lines up and seals needs a lip, a groove and a gap — easy to get wrong | On a split box: lip and groove with your clearance, an optional second lip, and a shadow-line gap so the seam looks deliberate |
| Standard bottle and jar threads | Caps, adapters and funnels for real containers are a top functional print | Presets alongside ISO / UNC: PCO-1881 / 1810 soda bottles, GL45, mason jars, garden-hose thread |
| Living hinges and flexures | Compliant parts replace pins and springs, but only work printed flat at the right thickness | Generator: thickness per material, length, hard stops; warns if it wouldn't lie flat on the bed |
| Springs and coils | Common functional printed parts | Helix generator with pitch, turns and wire profile; reuses the thread machinery |
| Sweep with twist and scale; lofts with guide rails | Handles, horns, ducts | Extends the existing Sweep and Loft |
| Text on cones and spheres | Labels on tapered cups and domes | Cylinders are done; cones need the letters to taper |
| Variable fillets on the model | Organic transitions | A ball at each end for the two radii (the second is only in Parameters today). Niche for printing |

### On-model controls

| Idea | Why it matters | Notes |
|---|---|---|
| A Cut / Join chip beside Extrude's tag | Switching one is a trip to Parameters today | Small; the Auto choice is usually right |
| Make a variable from the keypad | The moment you want a variable is while typing a size | A *＋ Variable* key: names the value you're typing and puts the name in its place |
| Tap a line in a Parameters picture on the model too | The picture's lines and the model's shapes are the same sizes | Would light up the matching line in the picture |
| A band for text wrapped round a cylinder | Its size and place read better as a band than an arrow along the axis | Reuses the knurl / thread band |
| A wall caliper for a tube | Some people think in wall thickness, not inner Ø | An option beside the inner ring |

### Snapping

| Idea | Why it matters | Notes |
|---|---|---|
| Line up a joined shape by its own corners | A box joined onto a part lines up only by its middle while it's moved | Mesh the placed shape on its own for the drag (the quick-preview tool shape is already there) |
| Snap turning to other bodies | Squaring a part up to another means typing an angle | Snap the angle where one of its edges runs parallel to another body's edge |
| **Snaps to the part that follow it** | A point snapped to a hole's centre behind the sketch lands there but stays behind when the hole moves; *Project* is the linked way, and a step more | Keep the snap as a link (as Project's are: matched by position and kind, marked broken rather than guessed), projecting just the point or edge snapped to |
| Outlines of round faces seen at a slant | A hole seen askew gives its rims and their middles, no outline | The outline of a tilted cylinder is two lines too (its axis projected, offset by the radius); a cone's and a torus's need more |

### Fit, strength and printing

| Idea | Why it matters | Notes |
|---|---|---|
| **Strength modifiers in 3MF** | Walls matter far more than infill, and a boss or clip often wants more of both than the rest of the part | Mark a body or a region *strong*; the 3MF carries more walls / infill for just that region (per-object settings PrusaSlicer, Bambu Studio and OrcaSlicer read) |
| **Sacrificial bridges and stepped counterbores** | A counterbore or hole in a ceiling needs support — or a trick most people don't know | New Avoid-supports fixes: a one-layer bridge you drill out, or the stepped-bridge counterbore that needs no clean-up |
| **Mouse ears** | Thin corners lift; a full brim is a chore to clean off | One tap adds small one-layer discs under sharp corners that touch the bed |
| **Measure with digital calipers** | Measuring the real thing is half of every repair or mount | A Bluetooth caliper in keyboard mode types straight into the size box (DadCAD's keypad mustn't block it). Later, Web Bluetooth for calipers that stream values |
| Flush multi-colour text and logos | Text inlaid flush in another colour is one of the most asked-for prints | Text / SVG as its own body sunk flush in whole layers, exported as a separate coloured part of the same 3MF object |
| Image → relief or lithophane | Photo gifts are a favourite first print | Image to height map on a flat or curved panel; lithophane with frame and stand |
| Estimated print time and filament | Decide before slicing | Rough estimate from volume, walls and layer height |
| **Small sideways holes as a nice-to-have** | Avoid supports counts every sideways hole from Ø2 mm as a spot that "needs support", so a bracket with three M3 holes says 3. Most printers bridge the top of a small round hole (people print them round up to 10 mm or more); a teardrop there is for a true size, not to avoid support | List sideways holes under about 6 mm under *Nice to have* with the first-layer chamfer, not in the count. Adam's call on the size (found in the v0.26.1 check) |
| **Thin walls by line width, not nozzle** | Slicers draw a 0.4 mm nozzle's line 0.42–0.45 mm wide, so a wall of exactly 0.8 mm is a touch under two of them (Prusa: 0.9 mm) | A line-width setting beside the nozzle (default the nozzle's own), used by Thin walls and the export check |
| **Section area from the solid** | A section's area is cut from the drawn mesh: on round parts it reads up to about 0.3% under | Ask the kernel for the cut face's area once the slider rests (the mesh's while it moves) |

### Files and workflow

| Idea | Why it matters | Notes |
|---|---|---|
| Insert a part from another part | Reuse a bracket or a knob without redrawing it | A linked body that updates when the source part changes |
| Configurations (size tables) | One design, several sizes | Rows of variable values; export any row, or several side by side (which is how tolerance ladders are built) |
| Folders and notes in the timeline | Long parts get hard to follow | Group steps, add a note to a step |
| More templates | Every template removes a blank-screen moment | Hinge box, phone stand, drawer divider, pegboard hook, battery holder, plant pot with drainage, label tag |
| Select a whole sketch from the Bodies & Sketches list | Picks every shape of a sketch at once, ready to extrude | Tapping a sketch's name edits it today |
| Region picks on face sketches follow edits | A picked shape stays picked after its sketch is edited | Picks are dropped today when the sketch is redrawn |

---

## To fix

Mesh import's open cases are under [Known cases](#known-cases); the kernel's under
[Kernel improvements](#kernel-improvements); the rest of what doesn't work yet is in the README's
[Honest limitations](README.md#honest-limitations).

## Kernel improvements

[WASMLib](https://github.com/au12/WASMLib) (NVIDIA's SMLib, built from source) has been DadCAD's geometry kernel since
v0.16.0, and since v0.17.0 the only one in the app: OpenCascade is gone. Speed work goes into SMLib's own source in
WASMLib (`smlib/`), measured with `node bench/run.mjs` before and after ([docs/kernel.md](docs/kernel.md)).

### Faster

Where OpenCascade is still quicker, most noticeable first. (v0.17.0 took a bolt's thread from 561 ms to 34 — three
times quicker than OpenCascade — and the two below part of the way.)

| # | What | Where it stands | Direction |
|---|---|---|---|
| 1 | **Shells** | Shelling a filleted box takes 183 ms against OpenCascade's 53 (3.5×; 220 before v0.17.0 worked out edges on cylinders, cones and balls directly — a box with a boss shells in 88 ms, quicker than OpenCascade). Replayed natively again in November 2026 (80 ms native): the merge of the offset pieces is 31%, dropping the edge curves onto the fillets' B-spline offsets 27% (`SmSurface::DropCurve`, most of it evaluating the surface), the rest tracing and trimming. No quick win: each is SMLib's general B-spline machinery | Analytic line/quadric intersections in the merge; trim curves on the offset of a cylinder or ball (still a cylinder or ball) in closed form before they're turned into B-splines |
| 2 | **One boolean with many tools** | 48 holes cut in one boolean: 149 ms against 86 (1.7×; 217 before each cylinder was made once and copied). What's left is intersecting each cylinder with the plate's faces and tracing the circles onto the flat ones | Drop a circle onto a plane in closed form, as v0.17.0 does onto cylinders |
| 3 | **Volume and area of big imported solids** | SMLib integrates them slowly: 0.9 s for the volume of the 260-face storage unit rebuilt from a mesh, 1.3 s for its area (November 2026), against 0.1 s to fillet an edge of it. Nothing in the import or the checks asks any more (v0.17.7 fillets, v0.21 the import: volumes from triangles), so it's only *Mass & Size* on such a solid. Found while measuring: SMLib's tessellation of that solid *loses* volume as it gets finer (−0.03% at 0.05 mm, −0.4% at 0.003 mm), so fine meshes of rebuilt solids aren't to be trusted for volumes either | Replay `SmApiBrepComputeVolume` natively under callgrind; for faces made from a mesh, integrate their analytic surfaces (planes, cylinders…) directly instead of as NURBS |

### Left over from dropping OpenCascade

OpenCascade left the app in v0.17.0. What it handled that DadCAD still can't:

| What | Today | Direction |
|---|---|---|
| **Old free-form bodies** | A part rebuilt from an organic mesh before v0.17 (smooth fitted patches sewn to flat facets) was held together by OpenCascade with edges up to a tenth of a millimetre apart; SMLib won't close it, so that step says it can't be opened (v0.16 couldn't open it either). Re-importing the mesh rebuilds it. Tried in v0.23: cutting each edge where another's end meets it (8 cuts on the test body) and stitching up to 0.4 mm apart still leaves about 60 open edges — the patches' edges and the facets' don't follow the same path, ends included | Refit each patch to the facet edges round it (not its own trim curves), then stitch; worth it only if someone has such a part |
| **Big meshes as meshes** | A mesh brought in as it is (the *Mesh* choice, or what goes in when Confirm comes before the solid is ready) becomes a solid of its facets. OpenCascade sewed any number; WASMLib sews one flat face per triangle and gives up past 4,000 ("The STL isn't a closed solid"), so most sculpted and scanned meshes can't come in as meshes (found in v0.24) | A body that's a mesh, not a B-rep — drawn, exported and combined as triangles, Manifold for its booleans — or sewing in WASMLib that scales |
| **Tori from STEP files** | A torus comes back as the same surface turned about its axis: the same shape, but face info calls it a turned surface, and tools that look for a torus don't see one | Have WASMLib's `withAnalytics` recognise a torus |
| **STEP files with unusual entities** | A file using a surface or curve type the reader doesn't know is refused, naming it (OpenCascade read a few more) | Add each one when a real file needs it |

### Found by the import corpus (v0.26.2, v0.27)

| What | Today | Direction |
|---|---|---|
| **Booleans of faces that lie on one another** | Joining layers that meet face to face, with notches in those faces, leaves separate solids or fails (`SM_ERR`); cutting a box whose sides line up with another cut's can quietly do nothing. The main reason recovered trees fail on the calibration cube and the tie clip | Replay the failing union natively with `-DSM_DEBUG_CODE=1` (the calibration cube's first two layers are enough) |
| **Booleans of faces that almost lie on one another** (v0.27; replayed natively after it) | The cause behind the row above. About 40 failing calls from v0.27's fifty, replayed natively with `-DSM_DEBUG_CODE=1`, give up in about ten different places, not one: `FindRadialSector` finding no candidate side round an edge (`SmMerge.cpp` `MakeFaceuse`, the commonest), `IntersectInsertRelate` (1006), `DeleteEdge` in the clean-up, `MakeFace`, `Imprint`, `CheckForSqueezeVertices`, `RadialSectorOfCurveClassify`, `MergeEdge`. Most pairs have faces 1e-5 to 1e-2 mm apart or 0.001–0.1° out of line, but some fail with every pair of faces exactly flush, where one face of the rebuilt solid leans a ten-thousandth of a millimetre. About 18 of v0.27's fifty lose their sketches to it | Not one fix in SMLib's merge: each failure site is its own piece of SMLib's radial-edge code. Two workarounds were built and measured (see [Deferred](#deferred)) and neither gave a sketch. What would: making the rebuilt solid's faces exactly the planes the sketches will use *before* any boolean (the solid built from the snapped sketch planes, not from the fitted ones), so the analysis booleans see exactly flush faces |
| **The mesher on a torus closed both ways** (v0.27) | `SmApiTessellate` gives no triangles (`SM_ERR`) for a face on a torus patch that's closed round the ring and round the tube. DadCAD now builds a rim round's surface over only the part of the tube the face uses; a face that needs the whole tube still can't be drawn | Replay natively; likely the seam handling where both parameters wrap |
| **A solid that won't stitch when read back** (v0.27; traced after it) | Jubilee's spring guide block builds, writes to STEP, and read back WASMLib's `StitchAndOrient` returns success with almost nothing joined: 282 shells from 288 faces, at any tolerance from 1e-5 to 0.05 mm. It isn't one bad face (leaving out any one, or the 41 that seemed to undo it, still leaves 183 shells) and it isn't the order alone (any 36 faces in a row stitch into a few shells; shuffled, nothing stitches). `SmApiStitchAdvanced` and `SmApiStitchIntoSolid` on the result refuse (`SM_ERR_NULL_POINTER` through the binding). The import falls back to the mesh | Replay `StitchAndOrient` natively on the faces as read (the native shim needs `brepFromFaces`' arguments fed from JSON) and find where it stops; check why the binding's advanced stitch calls get a null pointer |
| **The STEP writer hanging in WebAssembly** | `stepWrite` on the Autodesk FDM test part's 908-face solid never returned in WebAssembly, though copying it, turning it to B-splines and writing that each take under a second called from JavaScript, and natively the same solid writes in 1.4 s. For a body the writer would convert (one with turned surfaces), DadCAD converts it first (the same file). Not found: the solid read back natively is already all B-splines, so the native replay doesn't take the same path | Replay with the solid as built (not read back): save `brepFromFaces`' arguments *and* the `withAnalytics` step, then step through `stepWrite` natively |

### What SMLib doesn't do yet

Things OpenCascade did in v0.15 that the kernel still can't (v0.16.1 closed the chamfers and off-path sweeps that were
here):

| What | Today | Direction |
|---|---|---|
| **Split Face results kept between sessions** | A body with Split Face lines can't be saved to the results cache, so it's rebuilt when the part opens (slower to open, nothing lost) | Save the lines' curves alongside the body |
| **Each curved edge split to its own size** | SMLib splits a body's edges by one angle (it ignores the chord height on edges), so since v0.16.2 DadCAD picks the angle that keeps the body's biggest curve as accurate as its surfaces, and small curves on the same body get split finer than they need: a 60 mm disc with 12 pins draws in 100 ms instead of 65 | Pass the chord height to the edge split in SMLib's own source (`ConvertToPolyBrep`, `TessellateBoundaries`), so each edge is split by its own radius; then go back to the plain angle in `curveDeg` |
| **A fillet over a ball's pole** | SMLib can't round an edge that runs over the point at a ball's top or bottom where its surface's angles meet. DadCAD's balls are made turned so the planes people cut on miss their poles (v0.16.4), but a cut through a pole on purpose (a plane tilted to hit it), or a ball from a STEP file, still fails there | Find where SMLib's fillet tracing gives up at the pole (replay natively) and fix it in WASMLib's `smlib/` |

## Deferred

| Idea | Deferred because | Revisit when |
|---|---|---|
| Global Beginner / Advanced switch that hides advanced tools everywhere | Paused by Adam, November 2026 | He brings it back |
| Bringing Unfacet in as an import plugin | Decided against, November 2026: DadCAD's own importer with its review is the way (Unfacet's STEP of the storage unit was 10,269 flat facets out of 10,298 faces) | Not expected |
| Guided tutorials | Built, but every change to the tools means re-checking and re-recording them; paused (greyed out, *Coming soon*) while the rest settles | The tools and layout are stable. *Hints that can't go stale* (Ideas) covers some of the ground meanwhile |
| Slicer hand-off (open in OrcaSlicer / Bambu Studio / PrusaSlicer, send to OctoPrint / Moonraker / Bambu) | Printers need G-code, which means slicing; doing it well needs a slicer in the container plus printer profiles | After *Share an export* (Ideas) — then "open in slicer" links before any direct-to-printer printing |
| Plate arrangement in Print check | Bundled with slicer hand-off (the bed size is a setting now, used by the export check and *Fit to bed*) | Alongside slicer hand-off |
| Native apps (Mac, Windows, Android, iOS), local-first, possibly sold direct | Being weighed; the code stays portable (everything runs on the device) so the door stays open | Adam decides |
| Running real OpenSCAD (its WebAssembly build) for files DadCAD can't make itself (BOSL2 and other libraries, unusual `minkowski()` sums) | OpenSCAD is GPL, and it adds 10–15 MB to an app that works offline | People bring files that need them; or as a separate add-on downloaded on demand |
| Jointed assemblies (joints, motion, mates) | A second product's worth of work; Move plus print-in-place hinges cover most printing needs | Multi-part mechanisms come up often |
| Sketch solver: following the answer in small steps when a solve gets stuck (continuation) | Built and measured on ~5,000 test solves: it never rescued one the other fallbacks didn't, and it doubled the time to report a clash. Solves that need part of the sketch flipped over still fail, and this doesn't reach them either | A real sketch that should solve and doesn't — then try a path that lets a line turn through 180° |
| SMLib: several tools in one boolean (WASMLib's `mergeDisjoint`, behind `DADCAD_WASMLIB_MANY=1`) | Built and measured in November 2026: 48 holes cut in one boolean took 220–290 ms against 161–170 ms one at a time. SMLib's cost is each intersection (~60%), not each boolean, so batching saves nothing | SMLib's imprinting gets quicker; re-measure with `DADCAD_WASMLIB_MANY=1 node bench/run.mjs --kernels wasmlib` |
| Mesh import: thin out flat regions before merging | No file at hand cuts its flat faces densely: SMLib cuts a flat face into two triangles, and on the SolidWorks storage unit 5% of the triangles are on flats. Built blind, it couldn't be measured | A real download whose flats are cut densely (FreeCAD's standard mesher with a maximum edge length, say) that's slow in finding faces |
| Mesh import: the turned and face-by-face ways each in a worker of their own | The turned way finishes or gives up in 0.1–0.4 s on the test files, so a second worker would only find the faces again; v0.21 runs a multi-part file's parts side by side instead | The straight-from-the-mesh way (plan step 7) exists, making three ways that each take seconds |
| Mesh import: repeats of pockets, bosses and rounds as a count; half a sketch and a Mirror | Holes repeat as a count since v0.23 (the Hole step has its own Repeat). DadCAD's Pattern and Mirror copy bodies, not steps: a ring of pockets as a pattern would be a separate body joined on, harder to change than the step with every position it is now. Symmetric outlines already come back with symmetry constraints (edit one side, both follow) | Pattern and Mirror work on steps (a feature pattern) |
| Mesh import: pushed-up parts drawn straight from the mesh (plan step 7) | Its point is speed and robustness on parts that stitch slowly or not at all. Looked at again in v0.23 with six brackets: every one stitches, and those whose base stays a solid do because rounds are left in it — which this way needs out first too. The storage unit is the same. The plan says it becomes the default only by winning on the test set, and six files can't show that | The wider test set ([How it's measured](#how-its-measured)) exists |
| Mesh import: re-checking the surface only near what changed | The check is about 0.5 s of a 12 s round; the time is building the solid and putting the steps back on, which a partial check doesn't save | The check becomes a real part of a round's time |
| Building the kernel to use a phone's other cores | Measured on OpenCascade in November 2026: rebuilds were no faster, some slower, for two server headers and a bigger download. OpenCascade has since left the app | Exports become the slow part people notice on SMLib |
| Exports and imports spread over several cores | The bodies to export live in the geometry worker; another worker would have to read each body back from STEP before meshing it, which costs more than the meshing (a thread, the slow case, exports in 0.44 s since v0.23's sealed grid). Mesh import already uses spare cores where it pays: a multi-part file's parts side by side (v0.21) and the plain solid beside the steps (v0.23) | A part with many big bodies that's slow to export |
| Mesh import: two outlines crossed (plan C11) | No file in the test set needs it (the boat cleat that did isn't in the repo), and it's a new way of building the base — a side view pushed across, cut by a top view — with its own check, not a tweak | A second real part like the cleat, or the wider test set |
| Mesh import: swept shapes (plan C12) | Hooks, handles and tubes are one sketch carried along a path; recognising the cross-section and the path is new work, and none of the six files tested is one. Tubes of cylinders and tori already come back as a solid of exact faces | A real download that's a sweep, or the there-and-back set |
| Mesh import: threads checked by their shape (plan C15) | Building a thread of another depth means a depth on the Thread step and on every way it's built (the twisted extrusion, WASMLib's screw sweep, the hole's helix), and the one file that showed it (the threaded nut) isn't in the test set | The nut, or another thread that's off, in the test set |
| Mesh import: retrying a refused boolean nudged (the tool scaled 1e-5 to 1e-3 about its middle, a union swapped), for the import's working-out only | Built and measured after v0.27: natively it got most of the ~40 refused booleans through, but on the fifty downloads it gave no new sketch (the trees then failed further on: a leftover piece that isn't one sketch, a piece's STEP that won't read back), took 70 s longer, and failed tries left WASMLib trapping ("null function or function signature mismatch") | The trees' other blockers are fixed and booleans are the last one; then with a fresh copy of the kernel's state per try |
| Mesh import: setting fitted planes exactly square when they lean less than the tolerance across their size | Built and measured after v0.27 (and a first version in v0.27 that also merged planes): no new sketch on the fifty, two files a little worse (rounds lost on the Voron skirt foot, three bevels on an octagonal pocket) | The solid is rebuilt from snapped planes as a whole, edges and corners too (see the kernel row on near-flush booleans) |
| Mesh import: trying parts of 200–450 faces for a mixed tree | Measured after v0.27 on the eleven such files: no new sketch, 48 s more; every one stops at a refused boolean or a section that won't come out | Near-flush booleans are fixed |
| Mesh import: gear teeth, knurls and lettering as steps (plan C14) | Each is a recogniser of its own; v0.23 did teardrops, the one that turns up on brackets | A test file with gears or knurls |

## Shipped

By release, newest first. Patch releases are in brackets. Everything here is described in full in
[CHANGELOG.md](CHANGELOG.md).

| Version | What shipped |
|---|---|
| v0.27 | Mesh import on fifty more real downloads: small bevels come back as bevels (they were read as rounds), a rim's round always has its triangles, a part a hair off square is trued first, sections are trued to the solid's walls, one bad kind of step no longer loses the rest. a tapped hole keeps its thread, and a read-back with a piece that didn't close is refused. Of the fifty: meshes 11 → 7, solids 31 → 34, sketches 8 → 9; 805 → 670 s |
| v0.26 | Mesh import measured on twelve real downloads and fuzzed with 32,000 broken files: imports that wouldn't open (faces lost reading the solid back) fixed, STEP in inches at its true size, T-junction cracks split instead of skinned over, round faces with a stepped rim built, sketches for parts drawn away from the origin, a 3MF sample 11.5 → 2.1 s; readers that leave out a bad triangle instead of failing, linear 3MF parsing, no crashes or hangs on damaged files (v0.26.1: every Inspect tool checked on parts with known answers and against slicers' rules — two-line walls and thread crests no longer flagged, gaps flagged at half a line, Measure's ΔX / ΔY / ΔZ between the closest points or centers, center to center for holes, curved undersides found, spots shown from underneath) (v0.26.2: twelve more downloads — bodies that share a wall joined (a mesh before), an import that hung in the STEP writer finishes, stray facets dropped, a plate's 48 openings one sketch, walls leaning a hundred-thousandth upright, STL/OBJ units the same everywhere) |
| v0.25 | The view as a turntable (level from any view, no flip over the top), slides and pinches that hold what's grabbed, Shift + middle to turn; sketches snap to the part behind them as it was at that step — every edge seen through the plane, true lines and circles, centre lines and outlines of round faces from the side; Trim cuts circles and arcs in pieces and keeps what's left constrained; a constraint brings the second pick to the first, sizes kept; a graphics-memory leak, a half-opened tool and a Measure race fixed; big sketches drag five times as fast; sizes checked against the maths, random sketches and random input; a Trackpad switch, Collinear, a tool's handles clear of the phone's view buttons (.1) |
| v0.24 | Meshes of shapes stacked together import as the one part they make (an empty solid before, for any file of more than one piece), as a mesh too; a small STL read as millimetres, as the slicers read it; Auto keeps a coarse small part's rounds round; coarse turned parts at their true size; a crack inside a mesh ignored; tapers in recovered sketches sized by their ends |
| v0.23 | Printed brackets import properly: rounds the face finder split up put back together, rounds that ease into their faces as fillets, finding faces twice as fast, the plain solid beside the steps; holes in rows, grids and rings as a count (the Hole tool's *Repeat*), teardrop holes as steps. Watertight thread exports, 5× quicker. Printed versions, Share an export, Back that steps back, the screen kept awake, storage kept, Trace a photo and Import on the start screen, Trace edges in the photo tool. Phones and several devices (.1): two devices never overwrite each other (brought up to date, asked on a clash, *Keep both*), saved the moment the app is put away, iPhone file picking, Share for STEP / DadCAD, Back closes the search and a tool's sheets, a deleted part stays deleted, a photo-only sketch kept, the top bar below an iPhone's clock, a start screen and action bar that fit a phone, Reload for a new version, a quick parts list. Double tap that works with something already picked and on a slow phone (.2) |
| v0.22 | Imported sketches worth having: every recovered sketch fully defined in round numbers; holes named and matched to the Hole tool's presets (clearance, insert, cap-screw counterbore, nut trap, magnet, bearing, pilot); Stand it square; a piece that isn't a sketch comes in as a solid beside the sketches; *Make this a step* on a round or hole left in an imported solid. The floor grid is the printer's bed, and a button under Home shows its build volume (.1) |
| v0.21 | Mesh import in the main view: on screen at once, faces filling in, Confirm whenever you like with the rest offered as a swap, a review you can question, results remembered by file, the same part on every device; volumes from triangles and corner rings fixed together (storage unit 68 → 39 s); fine SMLib exports read right; huge meshes thinned. Drop files on the window, paste pictures and SVGs |
| v0.20 | The sketch tools overhauled: every shape variant, Extend, Break and sketch Chamfer, constraints as tools; a desktop row of family buttons and a five-button phone dock. Double-click a line, circle or arc to type its size (.1) |
| v0.19 | Turned parts import as one profile sketch revolved, threads as steps; revolved cylinders, cones and balls are what they are to every tool. Framing that keeps up: follows shrinking work, Confirm stays on the new work, panels make room (.1) |
| v0.18 | Mesh import review before anything goes in (steps / faces / facets, spots off the mesh), a tolerance slider, Steps / Solid / Mesh; the rebuilt part checked against the mesh's surface; countersunk holes with a chamfered back edge |
| v0.17 | OpenCascade out of the app (23 MB lighter): DadCAD's own STEP reader, mesh import on WASMLib. Threads drawn smoothly (.1); revolve across the axis (.2); Round / Bevel all edges (.3); drag the view cube (.4); lofts untwisted (.5); tap outside the timeline to put it away (.6); mesh import takes rounds that meet off together, the storage unit 46 → 27 s (.7); imported fillets build in the timeline (.8) |
| v0.16 | WASMLib (SMLib built from source) as the geometry kernel, a third the size of OpenCascade. Two-distance chamfers on curved edges and off-path sweeps (.1); curved edges to the chord height (.2); an arc split at a ball's pole is one edge (.3); every edge of a notch in a ball rounds (.4) |
| v0.15 | Snapping follow-ups: bodies line up while they're moved, points snap along splines, Tab or holding still steps through overlapping snaps, a magnifier on phones |
| v0.14 | Quick previews while dragging: cuts, joins, holes, patterns, Combine and text follow your finger |
| v0.13 | Snapping rebuilt (intersections, tangents, extensions, equal sizes, the model's edges, Alt to place freely). A hold-to-disable Snap button on phones (.1); the view stops drawing when nothing moves, edits send only what changed (.2) |
| v0.12 | Mesh import rebuilds parts as the steps that made them: sketches, extrusions, pockets, a revolve, tapped holes. Mixed-direction parts, twice as fast on big exports (.1); leftover fillets taken off in a second pass (.2) |
| v0.11 | OpenSCAD import with DadCAD's own interpreter; the Customizer becomes the step's settings. `offset`, `text`, `hull` (.1); `minkowski`, `resize` (.2); fine CAD meshes rebuilt as solids (.3) |
| v0.10 | On-model controls shaped like what they change: rings, bands, a ball on the rounding, count chips, tabs on planes, a caliper for Shell, arcs; pictures in Parameters |
| v0.9 | Export check with fixes, load checks against the layers, Paint and multi-colour 3MF, dovetail keys, more hole kinds, Avoid supports redone, DXF / SVG, Scale, the photo tool finds the paper. Thread tolerance at export (.1); orbit setting (.2); view cube highlight (.3); Parameters open with each tool (.4–.5); restore deleted construction geometry (.6); a beta-test pass over every tool (.7); one layout for every on-model control (.8) |
| v0.8 | Fit calibration at export, thin walls check, Round for printing, press-fit, insert, magnet and bearing holes, embedded hardware with a print pause, reference bodies, a hardware library, sketch constraint status. Constraint badges, "why won't this move?", named snaps, a camera that frames the work (.1) |
| v0.7 | Construction planes, axes and points; the File menu under the logo. Show / hide the timeline (.1); double-click a face to sketch on it (.2) |
| v0.6 | Meshes rebuilt into editable solids on import, with fillets, chamfers, holes and threads as steps |
| v0.5 | Command search, see-through and X-ray, section hatching, UI size, text round cylinders, insert / nut-trap / fit presets, teardrop holes. A labelled timeline (.1); move arrows drawn as they lie in space (.2) |
| v0.4 | Shapr3D-style tool controls, move / rotate on the model, value tags, DadCAD's own keypad. Much faster threads, knurls and gears, results kept between sessions (.1) |
| v0.3 | Photo underlay for tracing, sketch splines, linked projected edges, starter parts. Selectable sketch shapes (.1); Create categories and Templates (.2); perspective arrows, click-to-jump timeline (.3); Split Face, Variables (.4) |
| v0.2 | Sketch fillet / offset / project / mirror / pattern, push/pull, draft, sweep, loft, print check, knurl, gears, hinges, snap-fits, thumbnails, share links. Drag arrows on the model, navigable timeline, global snapping (.2–.3) |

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
