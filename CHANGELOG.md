# Changelog

## v0.30.1 — 2026-12-24

Three faults found right after v0.30.0, all about a step that's too much for the device: a part could come back without one of its steps and say nothing, the iPhone app could end up on an empty screen, and one heavy part could keep you out of the app.

### Fixed
- **A part that came back without one of its steps, and didn't say so** (since v0.28.0). When you press *Stop* on a slow step, the steps after it are built without it. Slow results are kept so that a part opens quickly the next time, and these were kept as if nothing were missing. If the stopped step did work the next time, the ones after it still came back without it: a hole gone from the part, and no error anywhere. What's built without a step is never taken for the whole part now, and this update drops what was kept before.
- **An empty screen on iPhone and iPad.** A phone takes a page's memory back while DadCAD is put away, and the page starts again when you come back. The app did that five times, and after the next one the screen stayed empty until you forced the app to quit. The Android app closed itself the fourth time. The page starts again however often it takes now.
- **Locked out by one part.** A part that needs more memory than the phone has brings the page down, and since every start opens the last part again, it went down again each time. DadCAD now knows which step it was on, opens the part without it and says so, with *Try again*. The part itself isn't changed: on a computer the step is there. The same goes for DadCAD in a browser (tried in Chrome).
- **The phone's screen could stay on for good**, in the apps: DadCAD keeps it on during a long build, and if it went down in the middle of one, nothing switched that off again.
- **Names in a report.** A warning could carry the name of a step or a body into the report you make under *Settings → About*, which isn't meant to have any names in it. They're taken out.

### Added
- **Try again**, in the menu of a step that was left out because you stopped it or because it brought DadCAD down.

### Checked
- The page is really brought down for this, in the middle of a step: in a browser as an app and as a tab, on a simulated iPhone and iPad, and on an Android emulator. On real phones it hasn't been tried yet.

## v0.30.0 — 2026-12-24

DadCAD is an app now, for iPhone, iPad and Android. It works by itself: no server, no account, no network. If you do run a DadCAD server, connect to it in Settings and your parts are the same everywhere.

### Added
- **Apps for iPhone, iPad and Android.** They show the same screens as the web app, from files inside the app, so everything is where you know it.
- **Open with DadCAD.** STL, 3MF, STEP, OBJ, OpenSCAD and DadCAD files open from Files, your downloads or a chat. Exports go straight to the share sheet, and from there to your slicer.
- **Settings → Server**, in the apps: put in your server's address and your parts are on both. The password is asked for once, then the app has a key of its own. *Settings → About → Phones and tablets* in the web app lists what's connected and signs a lost phone out.
- **A second copy of every part**, among the app's own files: it's in your phone's backup, and the parts come back from it if the phone clears its web storage.
- **Check everything, and a report** (Settings → About), in the apps and the web app: DadCAD tries each thing it needs and says what isn't right. *Make a report* puts what happened in one file to send with a bug, with no part, name, address or password in it. *Debug mode* writes down more, for a week.

### Changed
- **A phone on its side works properly**, in the apps and the browser. On phones less than 820 px long, an open tool left a strip of the part 40 px high; now Parameters stands beside it, as on longer phones. The sketch's tools covered nearly half the drawing: its five buttons stand down the left, with their menus beside them, and the whole view is there to draw in. Turn the phone in the middle of a sketch and they move with it.

### Fixed
- **Buttons over one another on a short screen**: Fit, Home and the build volume ran under the timeline's button and the bar along the bottom. They're a row beside the view cube there.
- **The phone's keyboard covered the box you were typing in**, in windows that stand at the bottom of the screen, such as Settings. What you type into is now always in sight, with its button.
- **Text you couldn't read in the dark theme**: "Faces", "More" and the tolerance on the import's page. Every screen's text is now measured in both themes before a release.
- **Return closed a window whose button wasn't ready yet.** It waits for the button now.
- **"Sketch closed — what next?" stayed under the Print check**, Measure and Section.
- **A template's preview ran under the view's buttons** on a phone.

### Good to know
- The modeling runs as it does in a browser for now, and iPhones draw it at 60 frames a second. What works how is in [docs/apps.md](docs/apps.md).
- Before this release the apps were used by touch on a simulated iPhone, iPad and Android phone, not yet on real ones. If something's wrong on yours, *Settings → About → Make a report* and [send it along](https://github.com/au12/dadcad/issues).

## v0.29.0 — 2026-12-24

Inspect is three tools now, not eight: Measure, Section and the Print check. The Print check tells you what to put right before you print, in plain words, with a picture and a button that fixes it where DadCAD can. Two new things save plastic: print just one hole or clip to see whether it fits, and three small prints that teach DadCAD how your printer behaves.

### Added
- **Test print.** Tap a hole, a peg, a thread or a clip and DadCAD cuts out just that piece, standing the way it stands in the part, in up to seven sizes with the size on each. Four sizes of a Ø8 post are about 3 g. Tell it which one fits, and that size goes into the design, or into everything you export for this printer.
- **Calibrate your printer** (Settings → Printer). Three small prints: a peg and two rows of holes, a bolt and a row of nuts, and arms and bridges. Tap what came out right. DadCAD then makes holes wider and threads looser in what you export, by one amount for upright holes and another for sideways ones, and the Print check goes by the slope and the bridge your printer really manages. Each printer you pick keeps its own.
- **Wall thickness.** Tap a wall in Measure and it says how thick it is there.

### Changed
- **Print check** takes in what were Print Check, Avoid supports, Thin walls, Print-in-place gaps and Overlaps. It says how many things there are to fix first, lists them worst first, and pins the same numbers on the part. Tap one for what goes wrong, why, and what to do. *It's meant to be* takes one off the list for good.
- **Which way up.** When the part prints better another way, the check says so and what that clears, and turns it for you.
- **New things it looks for:** pins, holes and floors too thin to print, a part standing on too small a foot or too tall for it, a body that starts in mid-air, corners likely to lift, and a part drawn in inches by mistake.
- **More ways to fix:** thin walls to snap off under a long bridge, a wall made thicker, two parts joined, a part cut to fit the bed.
- **Measure** starts with the part's size and what it weighs in your plastic, and says what you tapped: *Round hole Ø5.2 mm, 12 deep*. Mass & Size is part of it.
- **Section** has *Front*, *Side* and *Top*, and cuts where you tap; a hole is cut through its middle.
- **The check before an export is the same check.** The two could say different things before.
- The old names still find the right tool in the search (`S`).

### Fixed
- **Two tools that disagreed.** An 8 mm tunnel was red in Print Check and fine in Avoid supports. A 0.6 mm sheet lying on the bed was called "one line wide": lying down it's three layers, and prints well.
- **Overhangs read short.** They were measured on the drawn triangles: a 10 mm ledge read 9.9, and a 33 mm shelf with rounded corners 26.8. They're measured on the faces now.
- **A mesh whose triangles don't meet** (each corner a few thousandths of a millimetre off) sent v0.28.0's import into minutes of work and gigabytes of memory. It's known for what it is in seconds, and comes in as a mesh.
- **The timeline button went missing** on a desktop while something was picked, when the bar along the bottom was a wide one.
- **Nothing was said** about a Ø1 pin, a Ø1 hole, a tower 5 mm wide and 100 tall, or a bar longer than the bed.

### Where the limits come from
- Every limit, what it's for and its source is in [What the Print check goes by](docs/printing.md): Prusa's guide to modelling for printing, Hydra Research's design rules, MIT's tests of a Bambu P1S, and Hubs' FDM guideline. A few are DadCAD's own, and the page says which.

### Checked
- The numbers are held to answers worked out by hand, what's found to made-up parts with known faults (270 checks), and all of it is tapped through in a browser on a desktop and a phone. The test prints and gauges haven't been printed on a real printer yet: if one doesn't come out as it should, please say so.

## v0.28.0 — 2026-12-24

Every modeling tool has been held to plain geometry: some 70,000 random cuts, joins, sketches, revolves, rounds and files, each measured against an answer worked out by hand or by counting, not by another CAD program. v0.27 got about one cut or join in thirty wrong, most of them without a word. What was wrong is fixed in DadCAD's own kernel, some sixty faults of it. Every result is now looked at before you get it, and what can't be made is refused with a reason, never handed over wrong. Importing gained too: of 74 real downloads, one still comes in as a bare mesh (twelve did).

### Fixed: making things
- **Shells with walls too short or too thin.** A 40 × 40 × 20 mm box with 1 mm rounds and a 2 mm wall came out with its walls 2 mm too low; with its top edges rounded, the rim was half as thick as the wall. Both are exact now. So are hollows round a countersink, round a post standing in a pocket, and where two walls run into each other. Every shell is measured before you get it: how thick each wall is, all over, whether there's a crack in it, and whether the opening is open.
- **Cuts and joins.** Of 2,936 random ones v0.27 got 97 wrong or refused them: a piece gone, a hole left shut, two pieces counted as one. Now 2 of 2,913 are refused and none is wrong. Parts a few thousandths of a millimetre out of line with each other were where most quiet mistakes were: 35 in 1,808, now none in 1,809. When one can't be made, DadCAD asks its kernel again in other ways, with everything sixteen times as big for one, before it says no.
- **Rounds beside other shapes.** Where a rounded lug or arm runs into a plate with rounded or bevelled edges, the round took up to a quarter too much, or a bite out of the plate: 54 of 100 such corners were wrong; 99 are exact now, and the last comes out 0.02 mm smaller than asked. The same goes for the corner between a round boss and a rounded edge, rims that run out into a countersink, arms as wide as their hub, and the walls of a window or a pocket picked as a face.
- **Ribs and gussets.** Round or bevel every inside corner of a rib at once, or one after another in any order, against a wall or a round boss: it all meets as it should. There was a notch at the top of each side, 2 × 0.65 mm on a 2 mm round, a bevel along a rib's edge could take 2 mm³ of the wall with it without a word, and most orders were refused. A rib drawn from the outline of a round boss works too, though it has only 0.16 mm of flat where it starts; OpenCascade won't round those.
- **Everything at once is the same as one by one.** Every edge of a part, every inside corner, every outside edge, picked together: checked against each edge and each corner done by itself, 501 lots of them on 44 everyday parts, and all agree.
- **A round bigger than the corner it goes round.** On a box with 3 mm upright corners and 5 mm round its top, three of the four corners came out as a rough patch, a quarter of a millimetre off the fourth. All four are alike now, and run on smoothly. One exactly as big as the corner comes out at exactly that size; it was made a hair smaller.
- **Bevels as wide as you typed.** Beside a round face a 1 mm bevel could come out nearly 3 mm wide: round a Ø14 mm hole across a Ø20 mm rod it took 70.7 mm³ where 21.3 belong. And a bevel bigger than the rounded corner it goes round left a soft bump there. Both are what you asked for now, to four figures or better.
- **Rounds and bevels that wouldn't go on.** Every edge, and every two that touch, of fourteen everyday parts takes one now (1,622 of 1,622). When a size really is too big, DadCAD says the most the edge can take, and says it in seconds: a gear with 966 faces used to take 80 s to refuse.
- **What a round leaves alone.** One could take the far end of a rod with it, or turn an earlier step's round sharp again. Every face it doesn't come near is now checked to be where it was.
- **Threads and knurls on a rod that isn't whole**, with a flat, a keyway or a cross hole: they filled the flat in again. They're cut out of what's there now, in a third of the time.
- **Push/Pull** follows walls that lean, and works on tapped plates and threaded rods, where it took minutes or was refused.
- **Draft** goes wall by wall, so a boss or a pocket with leaning neighbours takes one too. What it can't do yet it says: see the README.
- **Holes** can be drilled from inside a ring, a countersink is as wide as you typed (it was 0.02 mm narrower), and the M2.5 insert fits the common 5.7 mm long one.
- **Lofts** have real flat and conical sides you can sketch on, measure and hollow. No line is drawn where a loft or a round side merely starts.
- **Outlines with arcs and splines.** Of a thousand random ones pushed, turned, swept and lofted, v0.27 refused 248 and got 44 wrong. All of them come out now. The commonest was one anybody would draw: a keyhole whose arc runs past the top of its circle.
- **Turned profiles.** An end a hair off the axis made a part of no volume. A ring with a channel running round inside came out with the channel solid. A turn of exactly 180° came inside out about once in a thousand.
- **Shapes missing in a sketch, or there twice.** A circle just touching a box's sides could be picked two or three times over, and two crossings close together were missed with the sliver between them. Of 11,500 random sketches nine have a shape missing now, about one in 1,300; it was one in two hundred.
- **Extrude, two sides, flipped** lost part of its depth.
- **A part of several bodies** can be rounded, bevelled and shelled, each body by itself.
- **The same part, every time.** The same steps could give a slightly different part depending on what was open before, or once the part was turned or resized. One part came out in five versions in eight builds. It's one now.

### Fixed: numbers and files
- **Volumes and weights** were out by up to 1.4%: a D-shaped slab weighed 0.6% too much, an M8 thread 0.3% too little. They're right to about eight figures now, areas and centers of mass too.
- **STEP files from other programs.** v0.27 read 28 of 29 round parts wrong when the file left out the seam most CAD programs leave out: a hole gone, a dome with no volume. They come in right. Files whose edges don't quite meet are joined the way the file says they go, and one that still has gaps says so.
- **Exports with triangles facing the wrong way.** A cone with a hole across it exported as 1,039 mm³ of a 1,201 mm³ part. Each face's triangles are checked now, and made again when they fold.
- **Fine exports of imported parts** no longer add triangles without end: a robot's leg took 113,800 and came out 0.7% too heavy; it's 15,400 now and right to 0.01%.

- **A piece missing in the drawing and the file, not in the part.** A boss with tiny edges round its side was drawn, and saved as STL, 850 mm³ short of the 23,209 it had. The cause is fixed, and when a face won't turn into triangles properly DadCAD tries again at other settings, then says so and doesn't save the file.

### Fixed: when something goes wrong
- **Only that step stops.** A bug deep in the kernel could stop it, and nothing worked again until you reloaded. DadCAD now starts a fresh kernel by itself, builds the part again without the step that did it, and says which one. The bugs behind it are fixed as well: 4.8 million kernel calls were recorded and played back under a memory checker until it had nothing left to find.
- **A no that never came.** In rare corners DadCAD asked itself the same thing over and over and never answered.
- **Which edge is in the way.** When one of the edges you picked runs along a strip too narrow for the size, it says so, and how wide the strip is, instead of "try fewer at a time".
- **Memory that only grew.** Resizing a knurled knob sixty times held 1 GB, more than a phone gives a web page; it's 241 MB now and stays there. A set-screw thread in a gear needed 5 GB; it needs 0.4.
- **A project saved by a newer DadCAD** opens in an older one with the steps it doesn't know left alone and named, not lost.

### Importing meshes
- **73 of the 74 real downloads come back as solids you can edit** (62 before), 22 of them with sketches you can edit (16). The one left is a screw thread test, half of it thread. Where a corner of the rebuilt part won't close, only the faces beside the gap are filled in with the mesh's own triangles, and the rest stays exact with its rounds, bevels and holes as steps. The Autodesk FDM test print, which v0.27 gave up on after three and a half minutes, takes 76 s.
- **Letters and L-shaped pockets are pockets.** The 20 mm calibration cube comes in as a box and six letters sunk into its sides.
- **Clearance tests and hinges keep their loose pieces.** A pin standing free in its hole used to be cut away with the hole.
- **A mesh kept as a mesh can be any size.** Past 4,000 triangles it was refused, which left out nearly every sculpted or scanned model. Now anything closed comes in, thinned to 20,000 triangles, and it says how far that moved the surface. Its flat areas are faces you can pick and sketch on, and cutting it takes under a second.
- **Meshes with something wrong inside** (walls between shapes drawn against each other, gaps that touch at a corner, a file written inside out) are put right.
- **Every step it offers goes on.** What an import settles on is built once more just as the timeline will build it, and a step that would fail there stays part of the solid. Rounds and bevels hold on parts read from a mesh, whose edges lie a hair off their faces, and picking half the rim of a hole takes the whole rim.
- **No made-up shapes.** A bent side cut into a fan of triangles could come back with a ball at its corner that isn't in the part.

### Added
- **A Stop button for a step that takes too long.** After ten seconds DadCAD says which step it's on and offers to stop it. The part is built again without that step until you change it.
- **"Only just touching"** in the check before export: two pieces joined along a line with no thickness come apart in your hand. *Show me* goes to the spot.
- **A step that has nothing to do says so** (a round on an edge an earlier one already took in) instead of failing.

### Faster
- **Meshes kept as meshes:** a 9,800-triangle one becomes a solid in 0.14 s (2.2 before), a 25,280-triangle one in 0.4 s (11 to 12), and a hole through it takes 0.46 s (6).
- **A STEP file of 6,765 faces** opens in 7.5 s (21).
- **Rounds on big parts:** the 2 mm one on the Autodesk test print takes 1.3 s (4.1). A knob with an M3 set-screw thread builds in 1.4 s (5.0), and the threads on rods in 2.8 s (10).
- **What got slower.** Looking at every result takes time. A box with all its edges rounded builds in about 50 ms (22 before), a bracket in 120 (70), an M8 bolt in 45 (28). A shelled box with a boss (42 ms, was 76) and a plate full of holes (105, was 130) are quicker. Importing a mesh takes longer where v0.27 gave up: the 74 downloads together 1,070 s, 798 before, half of them in under 8.2 s and the slowest in 101.

### Checked
- **Random parts** (`bench/csgfuzz.ts` and the others in AGENTS.md's table): on the released code 6,724 cuts and joins (one refused) and 5,897 counted cubes, none wrong without a word. Before that, on the builds leading up to it, what's in the table in [docs/kernel.md](docs/kernel.md#held-to-plain-geometry-v0280).
- **74 real downloads**, against v0.27: as solids 62 → 73, with sketches 16 → 22, none losing its sketches. A little worse: a magnetic base has 39 faces where it had 30, and one bracket (`DC-068`) keeps 2 bevels as steps where it kept 5.
- **What's still refused, plainly.** Of 528 random lots of edges picked together, 18 are refused. One of the 74 downloads stays a mesh. A random part sent out as a mesh and back is a solid within a thousandth nearly every time, but one in four has a size rounded or a few faces more than it had; one came back 0.4% too big, with a warning. The rest is in the README's *Honest limitations* and the ROADMAP.

## v0.27.0 — 2026-11-28

Fifty more real downloads through mesh import — Voron, Prusa, Jubilee and E3D printer parts, a robot arm, a trackball's scroll wheel, FreeCAD's fasteners, an ISS tool from NASA — and the general fixes they showed. Five that came in as meshes now come in as solids with their edges and holes as steps, a nut keeps its thread, a part of two pieces no longer comes in half sheet, small bevels come back as bevels instead of rounds, and a part saved a hair off square is trued first. Sketches barely moved (8 → 9 of the fifty): the kernel's booleans fail on faces that almost lie on one another, and that's now the one thing holding most of them back.

### Fixed
- **Small bevels came back as rounds.** A narrow strip between two flat faces was taken for a round whenever a cylinder touching both fitted it — and one always fits a bevel. Voron parts are full of 0.4 mm bevels: they came back as R0.4 rounds, the solid then missed the mesh at every one, and the steps were dropped or the import fell back to a mesh. A strip is now a round only if it's cut into as many flats as the file's other round faces would need for that curve; a single flat facet where the file cuts its curves finely is a bevel. The magnetic base: 3 rounds and 4 bevels → 17 bevels, 41 → 30 faces, 38 s → 7 s. The jam nut: 39 faces and no steps → 8 faces, 18 bevels and its tapped hole.
- **A round on a rim could come out with no triangles**, so the part showed a hole there, measured off the mesh, and its steps were dropped. The surface built for a rim's round (part of a torus) went all the way round its tube, closed both ways, which SMLib's mesher can't take; it now covers only the part of the tube the face uses. The Voron front idler: a mesh after 124 s → a solid with 11 rounds, 3 bevels and 3 pockets as steps in 86 s.
- **One wrong kind of step lost all of them.** When the part's volume was off and no step could be blamed, every step was dropped. Now the holes and pockets are tried on their own, then the rounds and bevels, before giving up. With the two fixes above, the Switchwire belt anchor, the wire clip, the umbilical mount and the skirt foot went from meshes to solids with steps (6, 5, 15 and 31 of them).
- **A nut came in with a plain hole and no thread.** A tapped hole is checked as a plain hole of its thread's size, against the crest as the mesh's facets give it. On Jubilee's jam nut the M42x3 hole is most of the part, and 0.03 mm on its radius was more than the 0.4% the whole part is allowed: the hole was dropped, its thread with it, and the nut came in 17% too heavy without a word. The check now allows a fiftieth of the pitch round a tapped hole's wall; a tapped hole that still can't be a step leaves its thread as a thread step; and when only one kind of step goes back on, the review says which kind stayed in the solid. The jam nut: a hexagon sketch, two bevel steps and a *Tapped hole M42x3*, within 0.3% of the mesh. Found by building each new corpus file again from its steps, which the timings alone didn't do.
- **A file of separate pieces could come in half solid, half sheet.** Every face was made and drawn, and the triangles added up to the mesh's volume, so the import passed — but read back from its STEP, one of the Prusa z-axis top's two parts hadn't closed: a sheet, with nothing to build on, and Mass & Size counting half the part. The NASA part was worse: 1.2% of it solid. A read-back is now refused unless every face is in a closed solid; the import then falls back as it does for any solid that won't read back. The z-axis top comes in as a plain solid of both parts (341 faces, within 0.2%); the NASA part as the mesh, saying why.
- **A part saved a hair off square** (three thousandths of a degree up to half a degree: a Klicky dock mount is 0.053° off) is trued before anything is fitted — turned about its middle by that hair, so it stays where it is, and comes in standing exactly square. Left as saved, every wall leaned a hair across the axes and no sketch could be drawn. Anything half a degree or more off is left as saved, with *Stand it square* offered as before. The review says by how much it was trued.
- **Sections read off the solid are trued to its walls.** A section cut through a rebuilt solid had corners two hundred-thousandths of a millimetre off the walls they belong to, and off each other from one layer to the next — enough for the kernel to fail when the layers are joined. Corners are now put on the walls they lie on, the same in every layer. The MGN12 rail guide: 68 faces and no sketches → one sketch pushed up, with 6 rounds and 28 bevels as steps, 5.2 s → 2.1 s.
- **Leftover pieces have to add up.** When part of a tree is sketches and the rest comes in as solid pieces, the pieces' volumes are checked against what the sketches leave before anything is built: a piece the kernel cut wrongly without saying so is refused there, instead of failing later or (once) passing.

### Changed
- **Which way a mixed part is drawn is chosen by how much of it runs that way.** The axes and up to forty of the part's own flat directions are ranked by the share of the surface that's along or square to each, and the best four are tried (two when the part has freeform faces), instead of the axes in order.

### Faster
- **Checking steps:** finding the edge a step names uses each edge's box, worked out once, and the engines that only check a result skip the work that's only for drawing. The Voron front idler's check rounds: 100 s → 70 s. The SO-101 robot arm's base: 67 s → 27 s.

### Checked
- **The corpus is 74 meshes now.** The fifty new ones are pinned in `tests/corpus/manifest.json` (GPL, CC BY, Apache, MIT and CERN-OHL files: fetched, never in the repo; nothing non-commercial). Before → after on the fifty: **as sketches 8 → 9, as solids 31 → 34, as meshes 11 → 7** — and two of the 31 "solids" before weren't solid all through (above), so it's really 29 → 34 and 13 → 7; their times added up 805 s → about 670 s. Every one that comes back a solid was built again from its steps and held to the mesh's volume: all within 0.4% but two coarse ones (a 740-triangle nut 0.5% under, an 1,120-triangle bush 1.2% under, their round faces truer than their facets). Thirty-one of them that come back in under about twelve seconds are in `npm test corpus`.
- **What got worse, plainly.** The Voron design cube kept 9 edges as steps and now keeps 1 (the others were bevels read as rounds; as bevels the engine can't put them back yet). The NASA part is a mesh now (it was never a real solid). Files that used to fail fast now take longer to succeed: the skirt foot 13 s (a mesh) → 44 s (a solid with 31 steps), the umbilical mount 3.6 s → 16 s.
- **Still meshes:** the Nevermore filter lid, Jubilee's spring guide block, FreeCAD's quadruped tibia, the Framework case cover, Adafruit's 8-way switch, trimesh's idler riser and the NASA part — shells left open at a corner, or (the spring guide block) a solid the kernel won't stitch when it's read back. In the roadmap with what's known about each.
- **The test suite ran out of memory** with the corpus in it (the kernel's memory passed 6 GB and the run was killed): `npm test` now runs the corpus in a process of its own.
- **Fuzzing** after the changes to finding faces: 522 broken meshes through mesh preparation (426 prepared, 95 refused with a reason, no crash; one took 35 s, the storage unit with every corner jittered, as before) and 60 through the whole import (49 checked parts, 11 refused with a reason).
- Adam's fixtures and the first 24 corpus files give exactly what they did.

## v0.26.2 — 2026-11-28

Twelve more real downloads through mesh import — a Voron camera mount and hotend mount, the Autodesk FDM test part, a Prusa/Orca quad OBJ, a calibration cube, a SolidWorks feature block, a sensor module in metres, Thingiverse parts in inches, a Tinkercad tie clip — and the general fixes they showed. A part made of bodies that share a wall now comes in as one solid instead of a mesh, one import that never finished now does, and a plate's 48 slots are one sketch instead of 48. Most of the new twelve still come back without sketches; the reasons are listed in the roadmap.

### Fixed
- **Bodies that share a wall came in as a mesh.** Many CAD exports write a part as its bodies, each closed, with the wall two of them share drawn once for each, back to back — four triangles on each edge round it. The join only followed edges two triangles share, so it saw scraps on each side, joined nothing, and the import was built from the one clean piece: a fifth of the Voron camera mount, then a mesh. Round such an edge the triangles are now paired as their solids go together. The camera mount comes in as a 41-face solid with its four chamfers as steps, within 0.02% of the mesh.
- **An import that never finished.** The Autodesk FDM test part (15,700 triangles) built its solid in 5 s and then sat in WASMLib's STEP writer for good (stopped after 50 minutes): six of its faces are turned surfaces, which the writer turns to B-splines along with the rest before writing, and in WebAssembly that never came back. DadCAD now does that turning itself first, for such bodies only — the same file, in about a second; every other body goes to the writer as before. The part still comes in as the mesh, after about three minutes: its rebuilt solid is up to 1.5 mm off in places, and the import says so rather than bringing in something wrong.
- **Stray facets stuck to the surface** (a quad written twice with its corners in another order — the OrcaSlicer quad OBJ has 92) are dropped before the pieces are read. A triangle is only dropped when every edge of it is open or crowded, never one that's part of a surface.
- **A thin strip of floor could be merged into a round it doesn't lie on** (the hotend mount, between a round's end, a wall and a chamfer: 0.2 mm off it), so no corner there could be built. A strip now goes to a neighbour whose surface it lies on, or stays a face of its own. The hotend mount still comes in as a mesh: its shell stays open where the fins meet.
- **Walls that lean a hundred-thousandth no longer block a sketch.** A face counted as upright only within a millionth of square, and a plane fitted to a mesh scaled from inches, or written in float32 far from the origin, leans more than that. Now the test is how far the lean moves the face across its own size, against the tolerance; the sketch is still checked against the solid as before. On the inch-sized pod bracket this took the faces wrongly in the way from 6,200 mm² to 540; what's left is real (walls 1.5–2.6° off upright and sideways holes).

### Changed
- **A plate's openings are one sketch and one cut.** Openings that run the same depth from the same face are drawn in one sketch and cut once, as a person would draw them: the dishwasher-rack plate's 48 slots went from 49 sketches and 48 cuts to 2 sketches and 1 cut, both fully defined.
- **STL and OBJ files are read in the same units in the app, the tests and the benchmark** (`src/io/meshunits.ts`). The sensor module in metres and the pod bracket in inches are measured the way you'd get them.

### Faster
- **Defining a sketch of many openings:** a dimension between points that are already fixed is dropped without being worked out — once an opening's first corner is placed, its other corners are. The rack plate's 48-slot sketch: 1.8 s → 0.7 s.

### Checked
- **The corpus is 24 meshes now** (`npm test corpus`: 59 checks), with the camera and hotend mounts' STEP files as twins. Before → after on the new twelve: camera mount mesh → solid with steps (3.7 → 3.2 s); FDM test part never finished → finishes as the mesh (176 s); rack plate 49 → 2 sketches (2.0 → 1.8 s); tie clip 200 → 165 faces; the other eight the same. The first twelve and Adam's fixtures give exactly what they did.
- **Fuzzing** after the repair and join changes: 1,500 broken meshes through mesh preparation (1,151 prepared, 343 refused with a reason, no crash or hang; six took about 31 s, all 23,000-triangle meshes with every corner jittered so nothing fits) and 100 through the whole import (76 checked parts, 24 refused with a reason).

## v0.26.1 — 2026-11-28

Every Inspect tool run on parts whose answers are known, and held against what slicers and printing guides say. Most of it was right; this fixes what wasn't — a two-line wall called fragile, thread crests called too thin to print, gaps flagged at twice the size that fuses, Measure's ΔX / ΔY / ΔZ taken from where you tapped, and a ball that Avoid supports said needs nothing.

### Fixed
- **A wall exactly two lines thick was shaded "one line wide".** 0.8 mm on a 0.4 mm nozzle — the commonest thin wall there is — came up orange: a cup shelled to 0.8 mm showed 6,149 mm² of "fragile" wall, and now shows none. Round walls were worse, because the view's facets lie a hair inside a round face; each measurement is now put back on the true surface, so a Ø200 tube with a 0.8 mm wall reads the same as a flat plate.
- **Thread crests were "walls too thin to print".** An M8 thread showed 60 mm² in red and 193 mm² in orange, and the check before export warned of walls thinner than the nozzle on every threaded part. A wall is two faces back to back; a sharp edge (a thread's crest, a chamfer's tip, where a thread runs out at the end of a bolt) narrows to nothing by its nature and prints with its tip rounded off. Those aren't counted now.
- **Gaps were flagged under a whole line's width; they fuse at about half.** A 0.3 mm gap — what Print-in-place gaps itself suggests — was painted as one that "will close up" on a 0.4 mm nozzle. The limit is now half a line and never under 0.2 mm: 0.2 mm for a 0.25 or 0.4 mm nozzle, 0.3 for 0.6, 0.4 for 0.8.
- **Measure's ΔX, ΔY and ΔZ ran between your two taps,** so they changed with where you happened to tap and didn't add up to the distance beside them (25 mm apart, with ΔX 12.12 and ΔY 5). They now run between the two closest points — or between the centers of two round things — and the panel says which.
- **Areas in an inch part were 25 times too big in Measure** (square millimetres over 25.4, with "in²" after them): a 1 in² face read 25.4 in².
- **Avoid supports said "Nothing needs support" of a ball,** while Print Check counted its underside. Curved faces were judged by their middle alone; they're now looked at across the face, so a ball, a dome hung upside down or a cone on its tip is listed (as something to turn).
- **Avoid supports showed you a spot from above** — where what needs support, which always faces down, can't be seen. Tapping a spot now looks up at it from a little under level.
- **Two bodies that touch had five faces each marked red** in Print-in-place gaps: the four round the shared face meet the other body along its rim. Only the two faces that lie against each other are marked.
- **Print Check's footprint read Y × X** (40 × 60 for a part Mass & Size calls 60 × 40).
- **Small things:** "-0 mm" is "0 mm"; the center of mass has its unit; an overlap's volume is in cubic inches in an inch part.

### Added
- **Measure: center to center for holes.** Two round faces — two bores, a bore and a shaft — give the distance between their center lines, with ΔX, ΔY and ΔZ of it (hole spacing); a round face and a round edge too. It was there for two round edges only.
- **Measure: more angles.** Between two straight edges, and between a straight edge and a flat face, as well as between two flat faces.
- **Measure: the distance drawn where it is** — a line between the two closest points with its size on it (the tag used to float between your taps). A picked body gives its size.
- **Print Check says how its angle is measured** — from straight up, so 0° is an upright wall and 90° a flat ceiling. Slicers disagree on this (Cura measures from upright, PrusaSlicer from level), so a bare "45°" only happens to mean the same in both.

### Changed
- **Thin walls & details says what slicers do now.** A wall under one line is "left out, or printed fatter than drawn" (slicers that vary the line's width print it at their narrowest line instead of dropping it), not "it'll be missing".

### Checked, and left as it was
- **45° as the steepest overhang, 30–75° on the slider.** Prusa's guide gives 45–60° depending on nozzle and settings, less with a 0.25 mm nozzle, up to 75° with all-round cooling.
- **Bridges up to 10 mm aren't listed.** The usual design rule; tuned printers manage more.
- **Walls in whole lines of the nozzle's width.** Prusa's own figures for a 0.4 mm nozzle are 0.45 mm for one line and 0.9 for two, so 0.4 and 0.8 are on the generous side by about a tenth.
- **0.3 mm as the gap between parts printed together,** 0.2 to 0.6 on offer: 0.3 is Prusa's starting value for parts that move; print-in-place models are published with 0.25–0.5.
- **A 0.4 mm chamfer against the first layer's flare.** Slicers shrink the first layer by 0.15–0.2 mm; guides suggest a 0.3–0.5 mm chamfer on top where the fit matters.
- **Material densities.** PLA at 1.24 and PETG at 1.27 g/cm³ sit inside the ranges on a filament maker's data sheets (1.17–1.24 and 1.24–1.30); matte and filled filaments run heavier. The other materials weren't looked up.
- **Text:** engraving under 0.5 mm deep, raised text under 0.4 mm and letters under 3 mm tall are flagged; FDM guides give 0.5 mm as the least depth for engraving and 0.3–0.5 mm for raised detail.
- **Mass & Size, Overlaps, Section and the gap check's distances** came out exact on blocks, rods, tubes, balls and a pin in its hole. A section's area is cut from the drawn mesh, so on round parts it reads up to about 0.3% under (a ball's middle: 313.3 mm² for 314.2).

### Under the hood
- `tests/inspect.test.ts` (60 checks worked out by hand, on both kernels) and `npm run test:inspect` (every Inspect tool by real taps, desktop and phone, in CI).
- Measure's geometry is in `src/core/measure.ts`; the kernel's `measure` returns the two closest points with the distance.

## v0.26.0 — 2026-11-28

Mesh import tested on twelve real downloads — Voron, Prusa, Framework, Thor, Moveo and Gridfinity parts, from SolidWorks, Onshape, Fusion, FreeCAD, OpenSCAD and Tinkercad — and fixed where they showed it fell short: two of them came in as solids that wouldn't open, two came back as hundreds of facets with no sketches, one of them after 11 s. Then the importers were fuzzed with 32,000 broken files; everything they found is fixed, and a damaged file now gets a plain refusal instead of a hang, a crash or a wrong part.

### Fixed
- **An import that wouldn't open.** The solid an import makes is kept as STEP and read back by the timeline; on two of the twelve (a Voron Tap solder jig and a Gridfinity cup) reading it back lost faces — "1 of 185 faces couldn't be made", "22 of 255" — and the part came in broken. The STEP reader now puts a curve's ends exactly on its corners when the file has them a hair apart, and reads the solid back at the tolerance it was stitched at. Both open now: the jig with 48 faces and three chamfer steps and two fillets, the cup whole. And the import never hands over a solid it couldn't read back: it tries the plain solid, and failing that brings in the mesh and says why.
- **STEP files in inches came in 39 times too big.** A file whose lengths are in inches (a CONVERSION_BASED_UNIT) was read as if the unit it's converted *from* were the file's unit. Units are now taken from the file's own unit context: the trimesh feature-type test part 1.16e10 mm³ → 190,445 mm³.
- **Cracks where a triangle's corner sits on another's edge** (a T-junction — common in OpenSCAD and Tinkercad exports) were filled as gaps, which put a second skin over the crack and stopped faces lining up. They're split now, so the triangles meet edge to edge, before any gap is closed. Small gaps (five corners or fewer) are filled flat.
- **A round face cut across by a step in its rim** (a boss whose top edge isn't level, a slot's end) couldn't be built, and the whole part fell back to facets. It's built now with a seam placed where it's clear of the rim's corners.
- **Sketches for parts drawn away from the origin.** The outline of a pushed-up part was taken from a box round the origin, so a part modelled off to one side (the Thor arm's stopper) was missed by it and came back as 472 facets. The box is round the part now: 7 faces and a two-sketch tree.
- **Crashes and hangs on broken files** (found by the fuzzing, below): an STL corner that isn't a number got through as NaN and broke everything after it (now that triangle is left out, and the review says how many were); a text STL with one bad line was refused whole (now only that facet goes); a binary STL whose size is off by a byte was read as text; OBJ files with old Mac line endings, or faces pointing at corners that don't exist; a damaged 3MF took 85 s to say so (18 ms now); a mesh with thousands of open edges overflowed the stack in the crack repair; a STEP file whose entities don't fit together threw a JavaScript error (now "the file is damaged — its entities don't fit together"); a file whose corners are absurdly far apart is refused before it's welded; a 3MF that isn't a zip says so. A kernel crash in the import's worker now ends that worker and starts a fresh one, rather than leaving it broken for the next file.
- **One more download, kept back from the tuning, crashed the import outright** (a SMLib error measuring a failed fillet); it now comes back as a 28-face solid with its hole as a step. Another came back unreadable and now has 222 faces and its ten chamfered edges as a step.

### Faster
- **A 3MF test part (trimesh's feature-type sample): 11.5 s → 2.1 s,** 386 faces → 86, now seven sketches and ten steps instead of a solid. The Thor stopper 0.7 s → 0.3 s. The twelve together: 33.8 s → 25.0 s.
- **Rounds of surface fixes that don't converge stop.** When a round of fixes leaves as many spots off the mesh as the one before, the import stops there and keeps the best checked result, instead of rebuilding again. The slowest fuzzed import went from 80 s to 39 s.

### Checked
- **Twelve real downloads, held to what they give** (`tests/corpus.test.ts`): each brought in as the app does, built again from its steps as the timeline reads them, with its STEP twin where the project ships one and nine parser cases (3MF Consortium samples, slicer test files, broken headers). The files aren't in the repo — their licences (GPL, CC BY-SA, AGPL) don't allow it — so `node scripts/corpus.mjs` fetches them, each pinned to a commit and checked by its SHA-256; CI fetches them before the tests.
- **One round of fuzzing** (`node bench/importfuzz.mjs`): files from the corpus and the fixtures, broken a byte, a number or a tag at a time — 22,000 through the STL / OBJ / 3MF readers, 1,500 through mesh repair, 8,000 through the STEP reader, 300 through the whole import. After the fixes: no crashes, no hangs, no NaN; of the 300 full imports 252 came back as checked parts and 48 were refused with a reason, none as a solid that doesn't open.

### Under the hood
- An import step can carry the tolerance its solid was stitched at (`tol`), and the timeline reads it back at that tolerance; older projects without it read as before.
- The 3MF reader's XML scan is linear (it was quadratic on a long unclosed tag).

## v0.25.1 — 2026-11-27

A trackpad switch, a Collinear constraint, a fillet's handles kept clear of the phone's view buttons — and the import test that failed on CI for v0.25.0 passes, because the review no longer says a solid is ready before it is.

### Added
- **Settings → Display → Trackpad.** With it on, two fingers on a laptop's trackpad slide the view — holding on to what's under the pointer, as a right-drag does — and a pinch zooms; click and drag still turns it. Off (the default), a two-finger scroll zooms like a mouse wheel, as before. It's a switch rather than a guess because the browser doesn't say whether a scroll came from a trackpad or a mouse. Also in the command search (*Trackpad on*).
- **Collinear**, the thirteenth constraint: two lines kept on one straight line, in the Constrain menu and offered when two lines are picked. As with the others, the line picked first stays where it is and the second comes onto its line, its length unchanged. Before, it took Parallel plus *On line* on one end.

### Changed
- **Trim and Break keep the pieces of a line in line.** A line cut in two used to have its second piece held parallel to the first (or level, if the first was), so the pieces could drift apart sideways; now they're collinear, and stay one straight line however the sketch moves.

### Fixed
- **A tool's handles and tags could land under the view buttons on a phone.** A fillet on the top right edge of a block, from the Home view, put its size tag under the column of buttons down the right, where a tap hit Fit or Home instead. With a tool open, the view now treats that column as a panel and frames the work clear of it (desktop is unchanged: its panels already leave room).
- **A line could be squashed to nothing without a word.** Making a line upright when its end was already on a level line through its other end (or level, with its end on an upright one) has only one answer — the line shrunk to a point — and the solver took it as solved and quietly did it. It's turned down now, naming what it clashes with, as every other squash already was. Found by the comparison with planegcs once it started making Collinear sketches.
- **The import review could say "A solid of 29 faces" when choosing *Solid* while the plain solid was still being worked out** — and Confirm then brought in the mesh. It says "Working out the plain solid" until it's ready. That's what failed v0.25.0's automatic tests: on CI's four-core machine the plain solid is built on a second worker, so it takes a few seconds, and the test pressed Confirm while the review said it was ready. The test now runs the desktop as a four-core machine, as CI does, and waits for the solid.

### Under the hood
- The comparison with planegcs (the solver DadCAD replaced) now generates Collinear too, leaves out of its freedom count the sketches whose constraints refer to themselves (a point mirrored about a line it's an end of — planegcs counts those wrong, and the counts it should give are tested separately), and compares named clashes as a share of what each solver turns down rather than a count (solving more left fewer to name, which counted against it).

## v0.25.0 — 2026-11-27

Turning, sliding and zooming the view hold on to what you grab; a sketch snaps to the part behind it — its edges, centre lines and outlines, wherever they are — as the part was when the sketch was drawn; Trim cuts a circle back to an arc and keeps what's left constrained; a constraint moves the second thing you pick to the first, not both half-way. Then a pass over everything for mistakes, leaks and slowness: a big sketch drags five times as fast.

### Changed
- **The view turns like a turntable, from any view.** The part stands on the bed and the camera goes round it and over it. From the **Top** view a drag across used to roll the world onto its side, and a drag down could leave it upside down or stuck; now a drag across spins it about the upright axis and a drag up or down tips it, the right way up. A fast drag over the top stops straight overhead rather than flipping down the far side. A view that isn't level to start with (straight on to a sketch on a tilted face) comes level as you turn it, without a jump. Turning still goes round what you grab.
- **Sliding the view keeps what you grabbed under the pointer.** In perspective, a right-drag on a far corner used to slide the view by the amount that suited the middle of the part: the corner drifted away from the pointer, or raced ahead of it. The slide now goes by how far away the thing you grabbed is.
- **A pinch holds what's between your fingers.** Zoom and slide together, about the point the fingers started on; it stays between them. Putting a third finger down, or lifting one and carrying on with another, no longer makes the view jump.
- **Shift + the middle button turns the view** (as in Fusion), for mice where that's the habit. Middle or right alone still slides it.
- **A sketch snaps to the part as it was at that step.** Editing an early sketch snapped to holes, corners and edges made *later* — things the view wasn't even showing. It snaps to what's drawn behind the sketch now, and a body you hide while sketching is no longer snapped to.
- **Snapping to the part wherever it is, not only where it touches the sketch's plane.** Every edge of the part is there to slide along or cross, seen straight through the plane — before, only edges lying on the plane were. Straight edges are exact lines and round ones seen square-on exact circles, so *Tangent*, *Intersection* and *On edge* are right to the last decimal. And two things that are no edge at all: a hole's or a shaft's **centre line** and its **outline** when you sketch looking at it from the side (*On centre line*, *On outline*) — the two things a side view of a round part is drawn from. A ball has its middle and its outline.
- **"On edge" on a round edge lands on the circle.** It used to land on the short flats the edge is drawn with, a little inside the true circle, and just beside each corner of them it found nothing.
- **A face's middle is the middle of its outline.** A hole near one side used to pull it towards the other.
- **One snap for one spot.** A corner that's also the end of an edge seen through the part, or the origin sitting on a face's middle, no longer makes you step through two or three snaps that land on the same point.
- **Trim cuts a circle between two crossings and leaves the rest** as an arc — it used to take the whole circle away (and a whole arc with it). What's left stays put: a trimmed line keeps its level or upright, the two pieces of a line cut through the middle stay parallel, an arc keeps its centre and radius, and each cut end stays on the line or curve that cut it, so the shape is still closed when something moves.
- **Trim works next to a point.** A tap on a line near its end, or near the sketch's origin, picked the point and did nothing.
- **A constraint moves the second thing to the first.** Pick a line, then a circle, then *Tangent*: the line stays exactly where it is and the circle comes to it, the size it was. Before, both moved to meet half-way, and a circle could change size to get there. The same for Parallel, Perpendicular, Equal (the second changes size where it is), Concentric and the rest; a point put on a line, or at its middle, goes to the line; of two points joined, the first stays. Where what should stay can't (it's held by something else), the sketch solves as it did before.

### Fixed
- **DadCAD used more and more of the graphics card the longer it was open.** Every redraw of a sketch, a tool's preview or the sketches on the model left its shapes behind on the graphics card: after a thousand actions there were 993 of them, climbing without end — the kind of thing that ends with a phone's browser throwing the page away. Now about 25, however long it's open.
- **A tool opened while a size was being typed could open half-way** (*"the node to be removed is no longer a child"*): the box being typed in committed its value as it was taken away, redrawing the panel that was being emptied. Found by the random-input test.
- **Measure could fail when picks came quickly** — a measurement that finished after the next pick tried to draw with picks that had gone.
- **A drag started with a pointer the browser had already let go of** could throw an error instead of being ignored (the view, the move arrows and the size handles).

### Faster
- **Dragging in a big sketch.** One step of a drag (solve, find the areas, redraw), before → after: a 40-line sketch 24 → 7 ms, 200 lines and circles 133 → 26 ms, 1,000 of them 768 → 95 ms. Half of a redraw was the browser laying the whole page out again for every label placed; the rest was looking things up by searching the whole sketch each time, and making every label again on every move of the view (now once a frame).
- **Finding a sketch's closed areas** is ten times as fast on a sketch of many separate shapes (a hundred plates with a hole each: 69 → 7 ms), by only trying curves against the ones near them. Checked to give exactly the same areas as before on 7,000 random sketches.
- **Pointing at edges** no longer makes thousands of small objects for the browser to clear up on every move of the pointer.

### Checked
- **Sizes against the maths.** 28 kinds of part — extrusions, revolves, fillets, chamfers, shells, holes, threads, patterns, sweeps, lofts, combines — built and their volumes compared with the exact answers worked out by hand: the worst is 0.045% off (a thread). The thread, tap-drill, nut and clearance tables were read against ISO 261 / 724 / 273 / 4032 and ASME B1.1 / B18.2.2: no wrong value found.
- **Random sketches.** 6,000 random sketches put through Trim, Fillet, Chamfer, Offset, Mirror and Pattern, the solver and the area finder: each tool either does its job or says why not — no crash, nothing left pointing at something deleted, no broken number, no hang. None found in the 6,000; 300 run with every test from now on.
- **Random input.** Thousands of random taps, drags, keys, tools and undos on a desktop and a phone screen, watching for errors and for anything left growing. That's what found the two faults above.

### Under the hood
- New tests, all in CI: `turntable` and `nav` (the view), `modelsnap` and `sketchsnap` (snapping to the part), `sketchtrim`, `solverkeep` and `sketchtools` (Trim and constraints, by real taps), `regions`, `accuracy`, `sketchfuzz`.

## v0.24.0 — 2026-11-25

Meshes made of shapes stacked together — a stem pushed into a cup, a pin through a block, letters sunk into a plate — import as the one part they make. Before, any file with more than one piece in it came in as an empty solid that wouldn't open. A small STL is no longer taken for inches, small parts cut coarsely keep their rounds round, and a coarse turned part comes back at its true size.

### Fixed
- **A file with more than one piece in it came in as an empty solid.** Two boxes overlapping, a box with a pin pushed through it, a box sitting on another, even two parts side by side: each came back as "a solid" of no faces, whose import step then said *STEP: no solid or shell in the file* (since v0.17). Now pieces that overlap or touch are **joined into one before anything is looked for**, the way a slicer joins them to print — the review says so ("The file had 2 shapes stacked together but never joined: they were joined into one first") — pieces apart come in side by side, and a hollow inside a part stays a hollow. Adam's MoonSwatch pusher (a tapered cup with a hollow stem standing in it, written as two shapes that were never merged) went from an empty solid to **one profile sketch spun round, fully defined, in 0.6 s**: Ø5 at the top, Ø4.5 at the foot, 2.9 tall, a Ø4 pocket and a Ø2.5 stem with a Ø1.4 bore. Choose *Solid* and it's nine true faces — a cone, three cylinders and five flats.
- **A small STL was taken for inches.** STL files don't say their units, and DadCAD read anything under 8 mm across as inches — so the 5 mm pusher came in as a 127 mm part, where its 32 flat sides were far too coarse to read as rounds at all ("A solid of 192 faces, 62% left as facets"). It now reads a mesh as millimetres unless it would hold less than a 2 mm cube (8 mm³), the rule Bambu Studio and OrcaSlicer use: a 2 × 1 × ¼ bracket is still inches, a watch pusher is 5 mm. *More* still offers the other units, with the size each would give.
- **Brought in as the mesh itself, stacked shapes said "The STL isn't a closed solid".** The *Mesh* choice — and the mesh that goes in when you Confirm before the solid is ready — joins the pieces too now, and comes in as one closed solid of facets.
- **Never an empty solid again.** The last-resort plain solid is now checked like every other result: one with no faces, or more than a couple of percent off the mesh's volume, isn't offered — the mesh comes in instead.
- **A crack inside a mesh no longer spoils its import.** Quick modellers sometimes leave a crack of no width inside a part — the pusher's pocket wall ran on 0.25 mm below its floor and straight back up. Its corners were counted as places the rebuilt part missed the mesh (so a perfectly good pocket wall was rebuilt from flat facets, and the turned profile failed its check), and the profile ran into the crack and back out. The surface check now knows a crack (or a flap) of no thickness is no surface of the part, and the profile leaves it out.

### Changed
- **Small parts cut coarsely keep their rounds round.** Auto picks how closely faces must follow the mesh from the part's size — 0.001 mm for anything under about 20 mm — which a mesh cut into 32 sides, or drawn a hair off true, can't keep: its round faces came back as dozens of flat facets (the pusher's tapered side as 32 flats, its foot 0.009 mm out of round). When that happens, Auto now tries the tolerance the mesh's own facets were cut to and keeps it if the rounds come back whole: the pusher's side is one cone, its plain solid 9 faces instead of 41, and *More* shows "0.010 mm (auto)". Parts that came back right at the size-based tolerance are untouched — the six test files give exactly what they gave before.
- **Coarse turned parts come back at their true size.** The profile used to follow the mesh's flat sides, which run inside the round face: the pusher's 32-sided Ø5 top came back Ø4.976, and a 24-sided R5 bar R4.973 — too far from 5 to round, so its sketch came in with no sizes at all. It's taken from the mesh's corners now, which lie on the round face: R5 is R5, and the sketch is fully defined.
- **A taper in a recovered sketch is sized by its ends.** The pusher's cone came out 2.889 mm tall, because its slanted side (2.911 mm) was the size rounded to 2.9. A slanted line at an odd angle whose length isn't round already is now fixed by where it starts and stops — 2.9 tall, R2.25 to R2.5 — and its angle and length follow. A bevel at a round angle, or a slant whose length is round to start with (the bracket's gusset), is sized as before.

### Under the hood
- The mesh import's worker uses [Manifold](https://github.com/elalish/manifold) — the library behind the quick previews — to join pieces: its WebAssembly is the one the app already has, and it's loaded only when a file has pieces to join. The worker is 51 KB bigger.
- Before → after on the test files (`node bench/meshimport.mjs`): the six in the repo give the same faces, sketches, steps and volumes as v0.23.2 (bracket3 3.3 → 2.7 s, storage unit 37.8 → 36.2 s, the rest within a second); the pusher 1.1 s and an empty solid → 0.6 s and a defined profile sketch.

## v0.23.2 — 2026-11-14

Double tap works every time now: with something already picked, and on a slow phone. And the automatic tests that failed for v0.23.0 and v0.23.1 pass again — every one of them reporting.

### Fixed
- **Double-tapping a line to size it missed when something else was already picked** — which is most of the time, since the last thing you sized stays picked. The first tap picks a second thing, the bar showing what's picked grows, and the view glided ~20 px aside to make room before the second tap landed: on the desktop the double-click did nothing, on a phone it picked the sketch's origin instead. After a tap the view now holds still while a second tap may come (0.45 s), then makes room as before. The same goes for double-tapping a face to look at it square-on.
- **A quick double tap could come in as two single taps on a slow phone.** DadCAD timed the gap between the taps by when it got round to each one, so when the first tap kept it busy (redrawing the view, saving) a double tap on a sketch line or circle to type its size, or on a face to look at it square-on, could miss the 0.45 s window — and only select and unselect. It's timed by the taps themselves now: two taps 0.12 s apart count even with DadCAD busy for 0.6 s after the first.
- **The double-tap test failed on the test machine for v0.23.0 and v0.23.1** (on its phone screen): the same flaw, made worse by a test that tapped only once DadCAD had finished with the tap before, and put the keypad away by deleting it — so it was still open underneath, and the next tap closed it and slid the view between the two taps. The test now taps at set times, puts the keypad away as Back does, and checks that each spot it taps finds the line or circle alone (not its dimension's label, which opens on one tap), so a pass means a double tap worked. Slowed down six and ten times, it passes; the old one failed at six.

### Changed
- **Every browser test runs on each push, even after one fails.** v0.23.0's failure skipped the three test suites after it, and v0.23.1's the five after it.

## v0.23.1 — 2026-11-14

A going-over for phones and for using DadCAD on more than one device. Two devices can no longer quietly overwrite each other's work, a phone saves the moment it puts DadCAD away, an iPhone can pick STL, 3MF and STEP files at last, Share sends STEP and DadCAD files as it does STL, and a dozen things that got in the way on a small screen are fixed.

### Fixed
- **Two devices could overwrite each other's work.** Leave DadCAD open on the phone, change the part on the desktop, pick the phone up again and carry on — and the phone's next save replaced the desktop's changes on the server without a word. Now each save says which version it was made from, and the server won't take one made from an older version than it has:
  - *Back in front with nothing new of its own*, a device checks the server and is brought up to date where you are ("Brought up to date with the changes made on another device"); mid-tool or mid-sketch it says so, with *Load it*, rather than swapping the part from under you.
  - *Both changed it:* the second device to save is asked — **Keep both** (yours stays the part, the other device's is kept beside it as "… (other device)"), *Use the other one* or *Keep this one*. Nothing goes until you choose.
  - *Opening a part* whose copy on this device has changes the server never got, while another device saved meanwhile: this device's changes are kept as "… (this device)" and you're told, instead of being dropped.
  - Merely opening a part never sends it back over a newer one: a part's picture for the parts list goes up once per change, not after every rebuild — and isn't taken for a clash.
- **A phone could lose the last change when it put DadCAD away.** Switching apps or pressing the lock button now saves on the spot and sends it to your server straight away; before, it waited on a timer that a page in the background may never run.
- **An iPhone or iPad couldn't pick STL, 3MF, STEP, SCAD or DXF files** — iOS greys out every file whose type it doesn't know when a picker lists file types. On an iPhone or iPad the picker now offers every file, and DadCAD says if it can't read the one picked. The picker also stays in the page while it's open, since iOS could drop the file chosen otherwise — the photo tool's picker included.
- **Share sent nothing for STEP and DadCAD files.** With *Share* chosen in Export, the "Ready to send" dialog closed the moment it opened (v0.23.0); it waits for your tap now, and a file type the share sheet won't take is downloaded instead.
- **Back left DadCAD from the command search.** Back now closes the search, a phone's sketch menu, a tool's Parameters or Selections (the tool and what it has picked stay — Back again puts the tool down) and a tool's help, before anything else.
- **Deleting the part that was open brought it straight back** — it was saved again on the way out. It stays deleted now, and a save still waiting to go to the server can't put it back either.
- **A sketch with only a photo in it was thrown away on Finish**, photo and all ("Nothing was drawn"), losing the scaling and straightening. A photo counts: the sketch stays, to trace later.
- **Installed on an iPhone, the top bar ran under the clock and battery.** The top bar grows by that much now, and on a phone held sideways nothing sits under the notch.
- **The start screen covered Fit, Home and the build-volume button on phones** (on a 375-wide phone the build-volume button couldn't be tapped). "What are we making?" moves down into the room below them when they'd clash.
- **The action bar ran off the edge of a phone**, the last chip half showing and ✕ out of reach (tap a flat face: *1 face · Sketch · Push/Pull · More*, no ✕). On a phone the bar always fits now: a long title takes two lines, a short one steps aside (what's picked is lit on the model), then a chip at a time goes under *More*.
- **Create's six categories on a phone were five and one**, with "Generators" broken mid-word. They're two rows of three, and Inspect's eight two rows of four.
- **A new version could only be had by reloading — and an installed app has no reload button.** The toast that says it's ready has a **Reload** button now, and until you use it *File → Update DadCAD* and *Settings → About* offer it too. What's open is saved first.
- **The 3D view could stay blank after a phone took its drawing surface away** in the background, until you touched it. It draws again as soon as it's back.
- **Bodies & Sketches stayed over a tool on a phone** when the tool came from a shortcut or a dropped file. It steps aside, as a tap outside it does.
- **"What units is this file in?" closed with Esc or Back** left the import waiting for an answer forever. It counts as Cancel.
- **Rename from a timeline step threw the phone's keyboard up** by itself; it waits for your tap, like every other Rename.
- **A server password with a colon in it never let you in** (only the part before the colon was compared); passwords are compared in constant time too. A malformed address gave a server error instead of *bad request*.
- **Settings → About said OpenCascade reads STEP files and rebuilds meshes** — DadCAD has done both itself since v0.17.
- **On a phone, a sketch shape's name ran under Finish** — *Rectangle* with its *2-corner ▾* is wider than a phone has room for beside Finish. When it won't fit, the shape's icon stands in for its name; a long tool name (*Plane Through 3 Points*) is cut short instead of running under Parameters. The shape chip is as easy to hit as the bar is tall.

### Faster
- **Your parts opens quickly on a phone full of parts.** The grid reads a small card per part (name, date, picture) instead of every whole part — megabytes each with photos, imported files and printed versions — and your server keeps each part's card while its file is unchanged, rather than reading every part on every list.
- **No upload after every rebuild.** A part went up to the server again each time it was rebuilt (opened, undone, redone), just for its picture; now its picture goes once per change, and the cloud icon no longer flickers *on this device only* in between.

## v0.23.0 — 2026-11-14

Printed brackets import the way they were made: their rounds come back as fillet steps, their screw holes as one hole repeated in a grid, sideways holes as teardrops — and finding a part's faces takes half the time. Exports of threads are clean and five times quicker, every print is kept as a version you can go back to, and on a phone, Back finally steps back instead of leaving.

### Added
- **Hole repeats.** The Hole tool's new *Repeat* lays every hole you place out in a **row**, a **grid** or a **ring** — how many, and the spacing (or the ring's centre and how far round), each a value you can type or drive from a variable. Four corner holes are one hole and *Grid 2 × 2* now, not four positions to move one by one. The panel says how many holes it makes in all.
- **Printed versions.** Every STL or 3MF export keeps a snapshot of the part as it was printed, with a small picture. *File → Printed versions* lists them, newest first, each with a note you can add later ("too tight", "perfect"); open one as a copy to compare, or put the part back to it — one undo. The same part exported twice is one version; an imported file's data is kept once however many versions share it; the last 30 are kept. They travel in the project file.
- **Share an export.** On a phone or tablet the Export dialog's *Send it* offers **Share**: the file goes to the system's share sheet — straight into Bambu Handy, PrusaSlicer, AirDrop or Files — instead of a download you then have to go and find. *Download* is still there, and the choice is remembered.
- **Back does what you'd expect.** Android's Back gesture (and the browser's Back button) used to leave DadCAD in the middle of a sketch. Now it closes the keypad, then a menu, dialog or panel, then puts the tool down, then asks before leaving a sketch with changes (*Keep sketching / Discard / Finish sketch*). Only with nothing left to close does it leave.
- **Trace edges.** In the photo tool, once the photo is straight and to scale, *Trace edges* draws the part's outline for you: a dark part on light paper (or a light one on dark) comes back as sketch lines along its straight sides — corners where they cross — and smooth curves round its holes and rounds, ready to tidy, dimension and extrude.
- **Trace a photo and Import a file on the start screen,** where the paused Tutorial button was: one tap from an empty part to the photo tool, or to bringing in an STL, 3MF, STEP or SCAD.
- **The screen stays awake** while the keypad is open (you're probably measuring the real thing), while an import works, and while a build takes more than a couple of seconds — and only then.
- **Your parts are kept.** DadCAD asks the browser to keep its storage on the first save, so a phone short of space (or Safari after a week unused) doesn't clear your parts, and the cloud icon says *on this device only* whenever the server hasn't got the latest.
- **Mesh import: holes in rows, grids and rings come back as a count.** Matching holes that are a row, a grid or a ring come back as one Hole step with a Repeat. Adam's L-bracket's eight counterbored holes are two *Counterbores for M4 cap screws* steps, each a 2 × 2 grid; the storage unit's four countersunk holes one step and a grid.
- **Mesh import: teardrop holes.** A hole printed on its side with a pointed roof (or a flat-topped one) comes back as a round Hole step and a *Teardrop* step — which way is up, the roof's slope, pointed or flat — instead of keeping the part a solid.

### Faster
- **Finding a mesh's faces takes half the time.** A fit stops as soon as it can't reach the tolerance, the sums it solves are built without a function call per point, and a doughnut-shaped round's centre line is searched on a few dozen points before all of them. Finding faces on the 21k-triangle bracket: 12 s → 6 s.
- **The plain solid doesn't wait for the steps.** On a device with cores to spare it's built in a worker of its own, so *Use it as it is* has the solid as soon as it's ready, while the steps are still being worked out.
- **Thread exports 5× quicker, and clean.** STL and 3MF exports of a threaded body now use the same even grid the view draws threads with, stitched watertight to the faces beside it: an M8 × 30 bolt exports in 0.44 s instead of 2.2 s, with under 2% of its thread's triangles folded (the kernel's mesher folded 6–32%, by up to 0.03 mm). If a grid can't be sealed, it falls back to the old way.

### Changed
- **Mesh import reads the rounds of printed parts.** Tested on six of Adam's brackets:
  - *Rounds the face finder split up* — a round between two flat faces seen as a few narrow strips — are put back together as one rounded edge and come back as a fillet step.
  - *Rounds that ease into their faces* (not quite a circle across) come back as the fillet that fits them best, the corners where they meet allowed that much more room in the surface check.
  - *A round that runs along another* (a top-edge round carried along a side round) is told apart from a chain of rounds across, so the one isn't mistaken for the other.
  - A round that failed where it came in the order is tried first; rounds tried one at a time to find the one that wouldn't go on are put back together after, if they still go on together.
  - Where a looser check of the rounds leaves gaps in the rebuilt solid, it's run again strictly instead of giving up on the steps.
  - The base of a part that's a plate with bosses on it is drawn as the plate's outline pushed through the whole height, the bosses as sketches on it.

  Before → after on one laptop core (`node bench/meshimport.mjs`):

  | Bracket | Triangles | Time | Comes back as |
  |---|---|---|---|
  | `bracket3` | 6.8k | **8.8 → 2.1 s** | Two sketches pushed out, 44 rounded edges as fillet steps, eight counterbored holes as two Hole steps each a 2 × 2 grid (before: a solid, one fillet step, eight loose holes) |
  | `bracket1.5` | 8.3k | **10.8 → 6.0 s** | Sketches, 44 rounded and 8 bevelled edges as steps, the holes as two grids |
  | `Bracket2` | 7.1k | 12.6 → 9.6 s | A solid that opens, its holes as steps (before: "1 of 103 faces couldn't be made") |
  | `Bracket8` | 17k | 28.1 → 20.9 s | A solid with 34 rounded and 3 bevelled edges and four hole steps |
  | `bracket-med` | 21k | 37.3 → 30.4 s | A solid with its holes and a few rounds as steps |
  | `bracket4` | 19k | 52.0 → 49.2 s | A solid with 5 rounded and 8 bevelled edges and six hole steps |

  The last four still don't come back as sketches — see Honest limitations. The storage unit (28.7 → 26.9 s), desk clamp (3.8 → 3.3 s) and USB-C insert come back as before.
- **Hole steps from older parts** open unchanged; *Repeat* starts at *Once*.

## v0.22.1 — 2026-11-13

The floor grid is your printer's bed now, and one tap under Home shows the whole space it can print in.

### Added
- **See your printer's build volume.** A new button under Home shows the printer's whole printable space as a lightly shaded box standing on the bed — 256 × 256 × 256 mm for a Bambu A1, 250 × 210 × 220 for a Prusa MK4 — so you can see at a glance whether a part fits, and how much room is left. Only the box's far walls are tinted, so it never dims the part in front, and you can't tap it by mistake. The button lights up while it's on, its label gives the size, it's under *Show build volume* in command search, and the choice is remembered on the device. It steps out of the way in a sketch.

### Changed
- **The floor grid is the bed.** The grid used to grow with the part (at least 200 mm across, whatever your printer). It now covers exactly the bed set in *Settings → Printer & bed*, centred on the origin, with the bed's edge drawn whole, and changes the moment you pick another printer or type a custom size. The squares still follow the part's size (1, 5, 10 or 50 mm); a part bigger than the bed simply runs off its edge.

## v0.22.0 — 2026-11-13

Imported parts come back with sketches you can actually drive — fully defined, in round numbers — and holes that know what they're for. A part saved tilted can be stood square in one tap, and a round or hole the import left in the solid can be made a step later, just by tapping it.

### Added
- **Sketches you can drive.** Every sketch the import recovers is fully defined now: lines horizontal and vertical, arcs tangent where they meet, equal holes equal, symmetric outlines symmetric, and dimensions in round numbers wherever the mesh allows (40, not 39.9987). Its origin sits somewhere that means something — the centre of symmetry, or the main hole — and the sketches of one part share it, so they stay lined up. The solver confirms each sketch is fixed and still makes the same part, or it comes in as drawn. Double-click a size, type 45, and the part follows. The desk clamp's 4 sketches, the USB-C insert's 4 and a rounded box's 1 all come in fully defined, in about 50 ms.
- **Holes named for what they're for, as the Hole tool's presets.** An M3 clearance hole comes back as *M3 clearance hole*, drawn Ø3 with a sliding fit — not "Hole Ø3.4". Likewise *Heat-set insert M3*, *Counterbore for M4 cap screw*, *Countersunk hole M3*, *Magnet pocket 6 × 3*, *Bearing seat 608* (its 0.1 mm press fit kept, not rounded away) and *Pilot hole M3*, each with its preset picked in the Hole panel, so changing M3 to M4 changes every size. A hex pocket over a bolt hole is a *Nut trap M3*: one Hole step, where it used to be a pocket cut into the sketch and a separate hole. Only what the measurements bear out is read; anything else stays the size it measures. On the USB-C insert its two holes are now *M2.5 clearance holes ×2*; on the Pi case, its screw posts' holes are *Pilot holes M3* — and those four come back as steps now, where they stayed part of the solid before (9.1 → 7.0 s).
- **Stand it square.** A part saved tilted — turned to print without supports, or exported at an angle — is offered *Stand it square* in the review. One tap turns it so its main faces lie on the axes (a plate tilted 30° and 10° comes back as one sketch on the top plane), and *Put back* undoes it. It's turned as a mesh too, if you bring it in as one.
- **Make this a step.** Tap a round, hole or pocket still part of an imported solid (left there by the import, or in a STEP file) and the action bar offers *Make this a step*. DadCAD tries just that one: the solid without it plus the step that puts it back, checked against the solid the way every import is. If it checks out, the import becomes the solid without it and the step goes in right after it — one undo, and *Undo* is on the message too. If it would change anything you've built on the import since, it's put back. A bearing seat on a plate: about 3.5 s in the browser; the USB-C insert's hole, 0.9 s.
- **Part of a tree beats none.** A part that's mostly a sketch pushed up but has a piece that isn't (a dome, a freeform grip) comes back as its sketches with that piece brought in as a solid and joined on, instead of all of it as one imported solid — the sketches still change the rest. Up to three pieces, while the sketches make at least half the part. A plate with a dome: one sketch and one solid piece, where it was a plain solid (7 s → 11 s, the extra spent checking the sketches build the same part).

### Fixed
- **A long import review squeezed its own switches.** With more step chips than fit on a phone, *The mesh / What it became* was squashed until its labels hid behind the next row; the review scrolls instead now.

### Changed
- **The import's worker can take a solid as well as a mesh.** *Make this a step* meshes the solid and takes its faces as the kernel has them — exact surfaces, nothing to search for — so the 377-face storage unit is taken apart in about a second instead of 30. Reading its STEP is most of what's left (4.7 s), and a second tap on the same import skips that.

## v0.21.0 — 2026-11-13

Bringing a mesh in feels instant now: drop it on the window and it's on screen at once, its faces colour in as they're found, and you can confirm whenever you like — the rest is worked out behind and offered as a swap. Pictures and SVGs paste straight into a sketch.

### Added
- **The import happens in the main view.** The mesh is on screen as soon as the file's read (before the import's worker has even started), where it'll go in your part. Its faces colour in as they're found — light for real faces, marigold for rounds, holes and pockets to be, teal for facets — and the steps appear as chips as they check out. One plain line on top says where it stands: "4 sketches, 2 steps" or "A solid of 61 faces, 3 steps, 2% left as facets".
- **Confirm whenever you like; the rest catches up.** Confirm brings in the best result checked so far — the mesh, then the plain solid (it's checked and offered first, before the steps), then the steps. The work carries on, and when something better is ready a chip offers *Swap in*: one undoable step, as long as nothing's been built on the import since (otherwise it offers to open it as a new part). On the 23k-triangle SolidWorks storage unit the solid is in at 27 s and its steps swap in at 39 s.
- **A review you can question.** Tap a step chip and its faces light up on the mesh, the rest dimmed; *Leave it in the solid* if you'd rather it weren't a step. *The mesh / What it became* flips between the file and the rebuilt part. Spots off the mesh are listed with how far off each is — tap one to fly to it. The tolerance (and, for an STL or OBJ, its units) are under *More*.
- **The same file again is instant.** Finished results are kept on the device by the file's fingerprint (the last dozen), so importing a file you've brought in before comes back at once, marked *Remembered*.
- **Drop a file on the window.** Any file DadCAD reads: a model comes into the part, a `.dadcad` opens, a picture goes to the photo tool and an SVG or DXF becomes sketch lines — in the open sketch, or a new one on the plane you picked (else the top plane).
- **Paste a picture or an SVG.** Ctrl / ⌘ + V a screenshot or a picture copied from a web page and the photo tool opens with it; paste an SVG copied from a drawing program and it becomes sketch lines.
- **Meshes over 400,000 triangles are thinned, not refused.** They're thinned to 250,000 first — flat areas most, edges and small rounds least, every corner kept one of the file's own — and the review says so; as a mesh, the file comes in whole.

### Faster
- **Volumes from triangles.** Every rebuilt candidate is meshed finely for the surface check anyway; its volume and area now come from those triangles in milliseconds, instead of SMLib's integral (1.2 s a time on the storage unit, twice a round). They're closer to the mesh, too: 546,611 mm³ against the mesh's 546,682, where the kernel said 546,997.
- **Rings of corner rounds fixed in one go.** Where a corner round of a kept face had to be rebuilt from facets, the next one round, joined to it without a crease, went off on the next build — one ring per build and check (the storage unit's 30 corner tori took three). Rounds of the same kind joined smoothly now go together. **Storage unit 68 s → 39 s** on the same machine, 4 build-and-checks → 2, the same 264 faces and steps; desk clamp 7 s and USB-C insert 0.4 s as before.
- **Nothing worked out twice.** The import's worker keeps each file's session: the mesh read and repaired once, its faces found once per tolerance, each result remembered. Switching Steps ↔ Solid, leaving a step in the solid or trying another tolerance starts from there. Finding faces doesn't wait for the geometry engine to load, either.
- **Parts side by side.** On a desktop with cores to spare, the parts of a multi-part 3MF are worked on at once, up to three workers; a phone keeps to one.

### Changed
- **The same answer on every device.** How hard the import tries is counted (build-and-checks, triangles fitted, patch work), never timed, so a slower phone takes longer and gets the same part as a desktop — before, five clock cut-offs (15–90 s) could give a phone a worse result.
- **A volume that's off is traced, not given up on.** The surface check now runs whatever the volume says, so the features that put the volume out stay in the solid and the rest stay steps — before, every step was dropped.
- **Units are guessed, not asked.** An STL or OBJ comes in at the likeliest units (millimetres, unless it's tiny); the size each choice gives is under *More* to change.
- **Smooth surfaces don't hold anything up.** Bring a sculpted mesh in as a mesh at once; its smooth patches are fitted meanwhile, region by region, and offered as a swap — and since nobody waits for them, they're tried on meshes up to 60,000 triangles (30,000 before).

### Fixed
- **Fine CAD exports came back as meshes.** Exporters cutting a flat face into just two triangles (SMLib's own, at fine settings) left the flat faces unread as faces, so the part looked sculpted: a rounded box cut that way (45k triangles) now comes back as one sketch pushed up and a fillet step on all 12 edges, in 3.8 s.
- **A hole's chamfer no longer pretends to have a switch of its own.** It's made as part of the hole, so it lights up with the hole and goes with it.

## v0.20.1 — 2026-11-12

Double-click a line, circle or arc while selecting in a sketch and you're straight into typing its size.

### Added
- **Double-click to change a size.** In Select, double-click (on a phone, double-tap) a line, circle or arc and the keypad opens on its dimension, ready to type — no more selecting it, finding its tag and tapping that. A rectangle's side opens the rectangle's width or height. With no dimension on it yet, the keypad opens on its length, diameter or radius as drawn (a 20 mm line shows 20), and what you type becomes a dimension, as tapping the dashed size tag does. A single click still just selects, and a double-click on a dimension's number opens it as before.

## v0.20.0 — 2026-11-12

Sketching is laid out the way you reach for it, with every shape drawn every way you'd expect — 3-point rectangles, tangent circles, centre arcs, curved slots, ellipses and more — and on a phone, each tool hands you back to Select when it's done.

### Added
- **Every shape, every way you'd draw it.** Each shape is a family now, with its variants: Line (line, centerline, from its middle, Line + arc), Rectangle (2-corner, from the middle, 3-point at any angle, 3-point from the middle, parallelogram), Circle (centre, 2-point, 3-point, touching two or three lines or curves), Arc (3-point, tangent off the end of a line or arc, from its centre — round whichever way you go), Polygon (corners on a circle, flats on a circle so a nut's size across the flats is the dimension, or from one side), Slot (centre to centre, overall length, from its middle, curved through 3 points, curved round a centre), Ellipse (whole, or part of one) and Spline (through points, or pulled by control points). Each is made of ordinary lines, arcs, circles and constraints, so dimensions, trimming, mirroring and extruding treat them like anything else. A 3-point rectangle comes out with 5 ways to move (place, turn, two sizes), a polygon by its flats with 4, exactly as you'd expect.
- **Ellipses.** Tap the centre, the end of one axis, and how wide it is the other way. Its axes are dashed lines through the centre: dimension them and it resizes. A part ellipse is drawn the same way, then from where it starts round to where it ends. They extrude, revolve, sweep along, offset, mirror, pattern and export to DXF / SVG; an extruded 40 × 16 ellipse 5 mm tall is within 0.2% of π·20·8·5.
- **Line + arc.** Draw lines as usual; press on the last point and drag away for an arc that leaves it smoothly, then carry on with lines.
- **Extend, Break and sketch Chamfer.** *Extend* runs the end of a line on to the next line or curve it meets and keeps it there. *Break* splits a line or arc where you tap (at a crossing if one's close), the halves kept in line. *Chamfer* cuts a corner off at an angle; the cut is a dimension you can change later.
- **Constraints as tools.** Pick Horizontal, Tangent, Symmetric… and tap what it applies to; with things already selected it's added straight away. Fix works on a whole line (both ends pinned).

### Changed
- **Desktop: one row of tools, families showing the shape you used last.** Select, then Line, Rectangle, Circle, Arc, Polygon, Slot, Ellipse, Spline (each showing the shape you used last — click it for that, click its corner or right-click it for the others), Point; Constrain, Dimension, Trim (Extend, Break), Fillet (Chamfer), Offset, Mirror, Pattern, Project; Photo and More (DXF / SVG). The switches — Construction, Constraints, Snap, 3D view — moved up beside Finish. A tool stays on until you pick another, as before. `E` starts an ellipse; `R`, `C`, `A`… start the shape of that family you used last.
- **Phone: Constrain · Dimension · Draw · Modify · More.** Five buttons along the bottom, each opening a menu like Create's. Draw shows the families: tap one and it starts the shape you used last, and shows the others to switch to. Modify has every editing tool in one tray; More has the switches, then Photo and DXF / SVG. The shape in use shows by its name in the top bar — tap it to change it.
- **Phone: back to Select when a tool's done.** Drawing a shape, rounding a corner, adding a constraint or a dimension, importing a photo — each hands you back to Select, so the next tap selects rather than drawing something you didn't mean. Long-press a tool to keep it on for a run of the same thing; ✕ (grey while a tool's on) puts it down, and in Select ✕ leaves the sketch as before.
- **Which shape a family starts with is the one you used last** (remembered on each device); until you've picked one, the first in its list.


## v0.19.1 — 2026-11-11

The view keeps up with what you're doing: it follows a shape as it gets smaller, not only bigger, stays on what you just made when you confirm instead of jumping out to everything, and makes room when a panel or the keypad opens.

### Fixed
- **Making something smaller zooms back in on it.** Grow a shape with its arrows or a typed size and the view backed off to keep it in sight, but shrink it again and it stayed zoomed out until you pressed Confirm — a 600 mm box cut down to 6 mm ended up as a speck under 1% of the view. Once the work drops below a fifth of the view, the view now comes back in on it (to about half the view) as soon as the new size lands. Nudging a size a little still leaves the camera alone.
- **Confirm stays on what you just made.** Confirming used to put the view back to how it was before the tool and then, if the new part wasn't showing well, fit everything — so a shape made off to one side was zoomed away from (on a phone, from 17% of the view to 7%) just when you'd want to work on it next. Now, if the view from before the tool shows the new work whole and at a usable size, it goes back there (round a fillet, and you're back where you were); if not, the view stays on the work, nudged only if part of it is out of sight. It never fits everything on its own.
- **Back into view the short way.** When something you were following goes off the edge, the view slides it back in at the same zoom wherever that's enough, instead of re-centring and zooming. Undo, redo and the timeline slider do the same when the model has left the view, instead of fitting everything.

### Changed
- **Panels make room instead of covering the part.** When Parameters, a side panel (Measure, Section, …), the keypad or a message opens, the model already slid into the space left — but a part that filled the view ended up partly under the panel (on a desktop, under Measure's panel). Now, if what you're looking at was all in view and no longer fits, the view backs off just enough to show all of it, and goes back to exactly where it was when the panel closes (unless you've moved the view in the meantime). Zoomed in on a detail, nothing changes zoom. The same goes for a window being resized or a phone being turned on its side and back.

## v0.19.0 — 2026-11-11

Turned parts — knobs, nozzles, funnels, inlets, anything that's the same all the way round — now import as the profile sketch spun round its axis, curves and threads included, in a few seconds.

### Added
- **Turned parts come back as a revolve.** When a mesh is the same all the way round one axis (threads aside), DadCAD cuts it through the axis and draws that outline as one sketch: straight lines, arcs, and smooth spline curves wherever it curves any other way (a flared neck, a funnel, a vase). The sketch is spun round the axis, and the threads go back on as Thread steps. Change a point in the sketch and the whole part follows. Nothing has to be pieced together face by face, so curved shapes that used to fall back to a mesh now come back whole: the inlet (a flared neck into a grooved base, a 9/16-18 UNF thread) in 4 s, as one sketch of 14 lines, 2 arcs and 3 curves, a revolve and its thread, within 1.2% of the mesh; the holder (a funnel with a 9/16-18 UNF thread below and a 2 mm thread round its rim) in 8 s, within 0.6%. Both used to come in as meshes.
- **Threads found from the outline.** Where the thread finder misses a thread, the cut through the axis shows it as a regular zigzag: its pitch from how far apart the peaks are, its sizes from how far out they reach, inside or outside from which side the material is on, and its hand from which way the zigzag moves in a second cut a little further round. Threads whose teeth sit on the shaft as separate pieces count too.

### Fixed
- **A thread on a revolved shaft.** Every face a revolve made was a "surface of revolution" to the rest of DadCAD, even a plain cylinder, so the Thread tool said "Pick a cylindrical face" on a shaft you'd just revolved. Revolved cylinders, cones and balls are now what they are, to every tool.
- **A false thread warning.** A thread with print clearance on a shaft turned to the size that clearance asks for warned "Face is Ø11.70 but M12x1.75 expects Ø12.00". It now checks the size with the clearance counted.

## v0.18.0 — 2026-11-11

Importing a mesh now shows you what it found before anything goes into your part, and checks the rebuilt part against the mesh's surface, not just its volume, so it no longer comes back with corners that are quietly wrong.

### Added
- **Check before it goes in.** After a mesh is rebuilt you see the mesh shaded by what each part came back as: marigold for steps (fillets, chamfers, holes, pockets, threads), light for real faces, teal for flat facets, and red dots where the rebuilt part still misses the mesh. Drag to turn it, pinch or scroll to zoom. Then choose how it comes in: **Steps** (the editable solid with its steps), **Solid** (one plain solid, rounds and holes part of it) or **Mesh** (the triangles as they are). Nothing is added to the part until you tap Import.
- **Tolerance.** A slider (0.001 to 0.2 mm, log scale) sets how closely faces must follow the mesh; Rebuild tries it, Auto goes back to the one DadCAD picks from the part's size. Looser finds more flat and round faces in a rough mesh; tighter keeps fine detail.

### Fixed
- **Corners that were off the mesh.** The rebuilt part used to be checked only by its volume, which holds when a corner is wrong both ways. It's now measured against every corner of the mesh, which lie on the surface the part was drawn with. A step that moves the surface stays part of the solid instead, and a face that's off (one fitted to a few scraps of facets, as SolidWorks leaves where rounds meet) is rebuilt from the mesh's own facets, there and nowhere else. Where fillets meet, DadCAD's corner may differ from the file's by a fifth of the fillet's size: that's the modeller's own way of rounding a corner, not a mistake. On the SolidWorks storage unit the wall-top junctions round the openings were up to 0.71 mm off the mesh; now they're within the tolerance everywhere but those corners, with every fillet still a step.
- **Countersunk holes with a chamfered back edge.** A through hole countersunk on one side and chamfered on the other came back as a two-distance chamfer standing in for the countersink, and the hole stayed part of the solid. It's now a countersunk Hole step, with a chamfer step on its far edge after it. The storage unit's four screw holes come back as "Countersunk holes Ø3.8 mm ×4" (82°, Ø7.5) and a 0.3 – 0.5 mm chamfer.
- **A fix to the surface never makes it worse.** If rebuilding a face from facets stops the solid building or a step going on, the last round that checked out is kept, with its steps.
- **Freeform patches that won't close.** When smooth patches leave the shell open, the freeform is built again as facets, which share the mesh's own edges: the pinning tray comes in as a closed solid instead of a mesh.

### Changed
- **Slower where it was wrong.** Bringing a part onto the mesh takes a build and check per round: the storage unit takes about 55 s instead of 25. A part that already matches (the desk clamp, the USB-C plug, the Aqara body) takes no longer.

### Faster
- **Hopeless solids are given up on in seconds.** A rebuild that would need more facets than the import takes is stopped before they're stitched, not after: the inlet takes 8 s to decide it stays a mesh, not 259 s.

## v0.17.8 — 2026-11-10

An imported mesh's fillet steps build when you open it, not just while it's being imported: the storage unit's rounds no longer show up as failed steps.

### Fixed
- **Fillet steps on an imported part failed in the timeline.** The import checked its steps on the solid it had just built, but the timeline reads that solid back from the file it keeps, and reading it turned each ball's seam to face another way. SMLib's fillet round a ball-ended bump depends on where that seam runs, so the storage unit's 1.25 mm and 1 mm rounds round its bumps went on during import and failed every time in the app. Balls now keep the frame the file gives them, and the import checks its steps on the solid read back from the file, exactly as the timeline will build it, so a step that can't go on stays part of the solid instead of showing as an error. The storage unit now gets all its rounds as steps: 22 rounded and 8 bevelled edges, every one building (it was 14 and 4 that actually built).

## v0.17.7 — 2026-11-10

Mesh import gets more of a real CAD download back as steps, and gets there quicker: a SolidWorks storage unit comes in in 27 seconds instead of 46, as 268 faces instead of 442, with its inside-corner fillets and the rounds along its top as fillet steps. Fillets and chamfers on any big part build several times faster too.

### Fixed
- **Rounds that meet at a corner come out together.** Where a wall's top edge is rounded and the round runs on round the fillet down an inside corner (every storage box and drawer), and where three rounds meet in a ball, the import used to give up on all of them, so they stayed part of the solid and blocked everything next to them. Now the fillet down the corner and the round along the top both come off, with the ball or the scraps of torus and cone a CAD program leaves where they meet, and they go back on as steps in the order they were made: the corner fillet first, then the round that runs round it. On the storage unit that's 26 rounded and bevelled edges as steps instead of 12 (its 2 mm inside corners and 0.75 mm top edges were all stuck before).
- **The flat top of a wall rounded on both sides came back as facets.** One flat face whose edges are all rounded off was mistaken for a facet of a curved face and merged with the scraps round it into 159 flat facets. It's a face again.
- **Faces beside a taken-out round could be pulled out of shape.** Closing the seam where a round came out, a point a millimetre off a long, flat face could be stitched into its edge, folding the face (the storage unit's top and side came back as facets for it). Seams now only take points that lie on the face, and a face that would fold says which point went wrong, so only that round stays.
- **Imported meshes DadCAD exported itself read better.** Since v0.16 DadCAD's STL exports are cut by its own kernel, which leaves fans of needle-thin facets where a rounded box's corner balls close in, and coarser turned parts. A rounded box cut at 0.002 mm (133k triangles) now comes back as a solid instead of staying a mesh, and a turned cap as its profile sketch revolved instead of a plain solid.
- **Big threads find their size.** An internal thread measured at 22 × 2 mm is now M22 × 2 (fine) instead of a custom 22.17 × 2.001; M18 × 2, M20 × 2, M24 × 1.5 and M30 × 1.5 were added to the fine pitches too.

### Faster
- **Fillets and chamfers on big parts.** Every fillet or chamfer checked its result by working out its volume, which the kernel does slowly — 2 s on a 250-face imported part, against a tenth of a second for the fillet itself. It now checks the result is a closed solid from its topology alone. Checking a mesh import's steps went from 24 s to 9 s on the storage unit, and editing a fillet on any big part is quicker the same way.
- **Picking edges on big parts.** Finding the edge a step points at measured the exact distance to every edge of the part; it now skips the ones whose box is too far away to matter (seconds on a 1,000-edge part).
- **Finding faces in a mesh** is about a fifth quicker (the storage unit 9.8 → 7.5 s, the clamp 5.5 → 4.5 s), finding the same faces: shape fits work on a spread of 400 points, a cylinder isn't fitted twice, and a torus's tube is searched for on 160 points.
- **Less work checking an import's steps**: the solid isn't drawn while it's checked, isn't rebuilt when only the grouping of its steps changed, and a slow part doesn't spend a second round on a few tenths of a millimetre of bevel.

Before → after on three real downloads (`node bench/meshimport.mjs`, in Node on one core):

| File | Before (v0.17.6) | After |
|---|---|---|
| USB-C insert, 812 triangles | 0.4 s: 4 sketches pushed out, 4 fillets, 2 holes | 0.4 s, the same |
| Desk clamp (3MF), 26k triangles | 7.1 s: 4 sketches, 10 fillets, a tapped Ø22.17 × 2.001 hole | 6.6 s: the same, the hole an M22 × 2 |
| Storage unit (SolidWorks), 23k triangles | 46 s: a solid of 442 faces, 12 rounded and bevelled edges as steps | 27 s: a solid of 268 faces, 26 as steps |

The OpenCascade-era import (v0.16.4) gave the same results on all three — the same tree for the clamp, a 492-face storage unit in 38 s — so nothing here was lost with the kernel; what had got slower was checking fillets on big parts.

## v0.17.6 — 2026-11-09

The timeline gets out of the way: when nothing is rolled back, tap anywhere else and it tucks itself away.

### Changed
- **Tap away to put the timeline away.** With the slider at the end (every step showing), a tap or click anywhere outside the timeline hides it, and the tap still does its job: picking a face, opening a menu, starting a sketch. Rolled back, it stays put until you tap the timeline button, so the slider and the greyed-out steps can't vanish under a stray tap; drag the slider back to the end (or tap jump-to-end) and tapping away hides it again. Dragging across the model to turn it isn't a tap and leaves the timeline open, as do a step's menu, a rename box and the toasts. A new test (`npm run test:timeline`) checks all of this on a desktop and a phone.
## v0.17.5 — 2026-11-09

A loft from one shape to a different one runs straight again: a rectangle lofted to a circle no longer comes out twisted.

### Fixed
- **Lofts between different shapes came out twisted.** Since WASMLib became the kernel (v0.16.0), each sketch's outline was handed to it as drawn, and it joined the outlines up from wherever each one happened to start, so a rectangle's corners landed at odd places on a circle and the sides corkscrewed — a 20 × 14 mm rectangle lofted 10 mm up to a 10 mm circle lost 9% of its volume to the twist (1,554 mm³ instead of 1,699). The outlines are now matched up before the loft is made, as OpenCascade did: when every sketch has the same number of corners, corner meets corner (each sketch turned to the start that keeps them closest); otherwise each outline is cut where lines from its middle through every sketch's corners cross it, so a rectangle's corners run to the circle at their own angles. Every outline also winds the same way, so a sketch drawn face down lofts the same. Rectangle to circle, square to hexagon, rounded rectangle to circle and circle to an off-centre circle now come out within a hundredth of a millimetre of OpenCascade's, straight and ruled. An outline that doubles back round its middle (a C) is matched by the distance round instead, and lofts where OpenCascade couldn't.

## v0.17.4 — 2026-11-09

The view cube turns the view when you drag it, as well as jumping to a view when you tap it.

### Added
- **Drag the view cube to turn the view.** Press on the cube (left mouse button or a finger) and drag: the view turns round its middle, the cube following the pointer just as the model does when you drag it, with drag up tilting the near side up. The cube is small, so a short drag goes a long way: across it is about a quarter turn. A press that doesn't move is still a tap, giving the view of the face, edge or corner under it. The cube's tooltip says so.

## v0.17.3 — 2026-11-09

"Round all edges" and "Bevel all edges" from a body's menu work again.

### Fixed
- **"Round all edges" and "Bevel all edges" said "Tap edges first".** A body picked from its menu (or with Whole body in the Fillet or Chamfer tool), or faces picked with Faces, wouldn't go in: Confirm only counted the Edges list, which was empty. Edges, faces and whole bodies now each count, so any one of them is enough. The smoke test now rounds and bevels a whole body from its menu, on a desktop and a phone.

## v0.17.2 — 2026-11-09

Revolving a shape round a line through its middle works: a circle turned round its own diameter makes a ball, about either axis.

### Fixed
- **A circle revolved round its diameter made nothing.** Round the sketch's X axis it said "That makes nothing solid"; round its Y axis it seemed to finish but no ball appeared. The kernel can only sweep what lies on one side of the axis, and given a shape across it, it quietly made a broken part with almost no volume (or, for a circle off-centre, 40% too much). DadCAD now cuts the shape at the axis first. All the way round, the far side is folded onto the near side and the shape is swept once. A shape that's the same on both sides (a circle round its diameter) is swept once from half a turn on too, since the two sides then cover every angle between them. Part of the way round, each side is swept on its own and the two are joined. Before, anything less than a full turn across the axis was refused ("The shape crosses the axis"). A circle across the axis now comes out within 0.1% of its true volume at 90°, 180°, 270° and 360°, in about 40 ms.
- **A ring revolved into a hollow ball came out solid.** Half a ring meets the axis in two places, and the kernel made the ball and its hollow as two separate solids, the hollow filled in (5,094 mm³ instead of 3,284). The hollow is cut out now.
- If the two sides of a lopsided shape can't be joined part of the way round, the step says so instead of making half a part.

## v0.17.1 — 2026-11-09

Threads look like threads again: smooth flanks, no dark stripes and no line down the crest, and they appear several times sooner.

### Fixed
- **Threads drew with dark stripes and jagged flanks** since v0.16, inside and out, along with a dark line down the crest. The kernel's general mesher laid a thread's surface out in a way that folded up to a third of its triangles back on themselves. The view now samples the thread's surface on an even grid with its normals worked out from the surface itself, as OpenCascade's view did, so threads are smooth again. They're crisper than on OpenCascade, whose grid shaded as fine hatching. The seam (where the thread's surface meets itself) isn't drawn as an edge any more. Long twisted extrusions and lofts with big smooth faces are sampled the same way.

### Faster
- **Threaded parts show up sooner.** An M8 × 30 bolt's thread is ready to draw in 31 ms instead of 700 (OpenCascade took 131), an M20 thread in 15 ms instead of 267, and an M8 nut in 52 ms instead of 241. Other parts are unchanged.

## v0.17.0 — 2026-11-09

OpenCascade is gone from the app. DadCAD now reads STEP files (assemblies too), rebuilds meshes as solids and opens older projects on its own kernel, so the offline download is 23 MB lighter. Bolts, holes cut all at once and shells build faster too.

### Removed
- **OpenCascade isn't downloaded or cached any more.** Everything it still did in v0.16 now runs on WASMLib, the app's kernel: the app's offline cache drops from 34 MB to 11 MB, and the first STEP or mesh import no longer waits for a second kernel to load (a moment on a phone).

### Changed
- **Rebuilding a mesh as a solid runs on WASMLib.** The fitted flat, round, conical, ball and doughnut faces and the smooth patches are made and sewn together by WASMLib, and the sketches and extrusions that made the part are worked out on its shapes, checked the same way as before. A very finely cut CAD part (a box with every edge rounded, 118,000 triangles) comes back as a 26-face solid in 11 s; v0.16 took 43 s and gave 11,600 faces, most of them flat facets round the bottom corners, where slivers of the mesh thinner than its tolerance are now joined to the face beside them. Free-form areas are fitted as smooth patches over their own plane (OpenCascade's filling surface is gone); one that curls over, like a band round a part, is cut into pieces that don't. An egg standing on a block (3,500 triangles) comes back as 6 flat faces and 19 smooth patches in 3.4 s, its volume within 0.02%; v0.16 took 28 s, gave 2,172 faces, and the result wouldn't open.
- **The rebuilt solid is kept in the project as a STEP file**, which any CAD program reads, instead of OpenCascade's own format.
- **Older projects open without OpenCascade.** A mesh import saved before v0.17 kept its solid in OpenCascade's format: DadCAD reads that format itself now and turns it into STEP the first time the project opens.

### Added
- **STEP assemblies.** Parts placed by an assembly (a part used twice, sub-assemblies) come in where the assembly puts them, each its own body. Before, the file went to OpenCascade.
- **Offset surfaces in STEP files** (a face defined as another surface moved out by a distance): exact for flat, round, conical, ball and doughnut faces, and fitted to within a thousandth of a millimetre for free-form ones.
- **STEP files that don't quite close.** Faces a little apart (from a program that works to a looser tolerance) are sewn together up to a hundredth of a millimetre apart, and a small flat hole where a face is missing is filled. A file that still can't be read says what's wrong.

### Fixed
- **Round faces that go all the way round** (a turned cap's sides, a rounded box's corners, a knob) came in from STEP files and older projects as slivers when their seam wasn't where the reader expected, so v0.16 refused most solids rebuilt from meshes ("The imported solid didn't come across whole"). They come in whole: four of five such bodies saved by v0.16 open with OpenCascade's volume and area (v0.16.4 opened one).
- **STEP export of a part with a sliver of a face** (a triangle a tenth of a millimetre long, as a rebuilt mesh can have at a sharp tip) failed outright. It writes now.
- **Pieces that came out empty.** When a cut left a piece whose skin the kernel kept in two parts (a rib cut off a plate), splitting the result into separate bodies gave empty pieces. They're whole now.

### Faster
- **A bolt's thread**: the M8 bolt builds in 34 ms instead of 561, three times quicker than OpenCascade (108). WASMLib knows which side of the swept thread is outside, so it no longer searches for it.
- **Many holes in one go**: 48 holes cut in one boolean take 149 ms instead of 217 (OpenCascade: 86), and one at a time 184 instead of 270. Each cylinder of a size is made once and copied.
- **Shells**: shelling a filleted box takes 183 ms instead of 220 (OpenCascade: 53, so still well behind), and the box with a boss 88 instead of 135. Where an edge lies on a cylinder, cone or ball, its outline on the face is worked out directly instead of traced; filleting a box's 12 edges takes 24 ms instead of 30 for it too.

## v0.16.4 — 2026-11-08

Every edge of a notch cut in a ball takes a fillet or a chamfer now. Three of its four arcs used to fail.

### Fixed
- **Fillets on a notched ball.** Cut an 8.5 mm square out of a 20 mm ball's top from the front plane and only the floor's arc took a fillet: the side arcs and the arc over the top said "Fillet failed", even at 0.5 mm. There were three causes:
  - **The arc over the top** ran over the ball's pole and along its seam (the line where its surface's angles wrap round). A ball was made with its poles on the up axis and its seam in the front plane, so a cut on the front plane landed right on them, and no fillet could round there (OpenCascade's couldn't either). Balls are now made turned, with their poles and seam off the three standard planes and the planes halfway between them. The same ball, the same size.
  - **One side arc, the mirror image of the other**, was a bug in SMLib, the kernel's own code. Near an edge's end, a fillet's surface is run on past the edge so the end can be cut cleanly. Past the edge's start it never was, so an arc whose start sat at the notch's floor failed, while the same arc running the other way rounded. Fixed in WASMLib: the two arcs now take the same amount off (8.296 mm³ at 1 mm).
  - **An arc ending where a ball's seam meets it.** A ball turned from a sketch has its seam in the sketch's plane. Cut it along that plane and the corner took the seam for an edge, then tried to cut the fillet's end against the ball itself. Also fixed in WASMLib's SMLib.
- **Chamfers on the same arcs**, which went the same way as the fillets.

## v0.16.3 — 2026-11-08

An arc the kernel cut in two is one edge again when you pick it.

### Fixed
- **Half an arc lit up.** Notch a ball from the front plane and the back wall's top arc runs over the ball's top, where the ball has a point the kernel has to keep: it split the arc in two there, so tapping it lit up half, tapping the other half counted as a second edge, and Measure gave half the length. Pieces of the same circle or straight line that meet end to end, with no other edge ending where they meet, now pick, light up and measure as one edge (8.78 mm for the 8.5 mm notch in a 20 mm ball, not 4.39). A circle cut by a line drawn across it stays two edges. Fillets and chamfers already treated a smooth chain as one, so nothing changes for them. (That arc still won't take a fillet: a separate kernel gap, on the ROADMAP.)

## v0.16.2 — 2026-11-08

Curved edges are smooth again: a selected arc lights up as a curve instead of a polygon, and big circles come out rounder in the STL.

### Fixed
- **A selected curved edge lit up as a polygon.** Since v0.16.0 the new kernel cut every curved edge into pieces by angle alone, whatever its size: 16 straight pieces to each half of a ball's rim, 32 round any circle. The faces either side share those points, so a big arc showed corners, the highlight traced them, and on part of the arc it sank behind the curved face beside it and showed as a thin outline. Curved edges are now held to the same accuracy as the surfaces, as they were before v0.16.0: the rim of a 100 mm ball cut in half is drawn in 32 pieces to each half instead of 16, 0.07 mm off the true curve instead of 0.27.
- **Big circles in exported STLs are rounder.** The same split went into exports: a 200 mm disc's rim was 0.12 mm off the circle in a fine STL (64 flats). It's now within 0.034 mm, 128 pieces round.
- **The cost:** SMLib takes one split for a whole body, so a body with one big curve splits its small ones finer too. A 60 mm disc with 12 pins on it draws in 100 ms instead of 65; a plate full of small holes, a ball or a filleted box draw no slower. Splitting each edge to its own size needs a change in WASMLib itself (on the ROADMAP under Kernel improvements).

## v0.16.1 — 2026-11-08

The three things v0.16.0's new kernel couldn't do now work: two-distance chamfers on curved edges, two-distance chamfers in inside corners, and a profile drawn off the path swept along a spline.

### Fixed
- **Two-distance chamfers on curved edges.** Chamfer a hole's rim 1 mm across the top and 2 mm down the hole, a cylinder's top, a boss's foot, a dome's rim, the straight edge where a flat meets a cylinder, the outline of an extruded spline, a cylinder cut on a slant, or the seam where two pipes meet. Each comes out at the volume OpenCascade gave in v0.15, to within a hundredth of a cubic millimetre. Round an extruded spline it's now exact, where OpenCascade's came out 3.5% short. Pick one edge of a smooth chain and the whole chain is chamfered, as with an equal chamfer.
- **Two-distance chamfers in inside corners add the chamfer.** In v0.16.0 they cut a wedge into the part instead. The v0.16.0 notes said they were refused; they weren't, they came out wrong. An inside corner chamfered 1 mm along the floor and 3 up the wall now adds that triangle of material. Equal chamfers in inside corners were already right.
- **Sweeping a profile drawn off the path along a spline** works, and the profile stays exactly where you drew it, round or lopsided. A circle drawn 1 mm off a spline path comes out at OpenCascade's volume, in the same place, and so does a flat bar to one side of it.

## v0.16.0 — 2026-11-08

A new geometry kernel. DadCAD now models with SMLib, built from source as [WASMLib](https://github.com/au12/WASMLib): open source under Apache-2.0, a third the size of OpenCascade, and faster on most everyday parts. OpenCascade stays in the app, but only loads when an import needs it. The sketch solver is DadCAD's own too.

### Changed
- **WASMLib is the geometry kernel.** Every step you build — sketches pushed and turned, fillets, holes, threads, knurls, text, shells, sweeps, booleans — and every STL, 3MF and STEP you export now comes from SMLib (NVIDIA's B-rep kernel), built to WebAssembly by WASMLib. Against OpenCascade on DadCAD's benchmark parts (the same parts, valid on both):
  - a tapped M8 nut builds in 166 ms instead of 1,991 (12×), and a bolt's STL comes out in 0.9 s instead of 7.4
  - a knurled knob 1,223 ms instead of 1,965; engraved text 622 instead of 699; a 30-tooth helical gear 730 instead of 944
  - 48 holes cut one at a time 383 ms instead of 991; joins of touching faces 8 ms instead of 35
  - fillets, the bracket and drafts are level
  - still slower: shelling a curved part (183 ms against 58), many holes cut in one go (251 against 92) and a bolt's thread (489 against 115) — what's planned is in the roadmap's new [Kernel improvements](ROADMAP.md#kernel-improvements)
- **Parts come out as they did.** One edge of a smooth chain filleted or chamfered rounds the whole chain (the top edge of a block with rounded corners goes all the way round). Sweeps keep the profile exactly where you drew it, follow round bends and mitre sharp corners, along paths of lines, arcs and spline pieces; a path that closes on itself makes a frame. STEP exports of parts with holes or hollows are one solid that other programs read back with the same volume.
- **Three things the new kernel refuses for now**, each saying so in its step: a two-distance chamfer on a curved edge, a chamfer on an inside corner, and a profile drawn off the path's centre swept along a spline (along lines and arcs it works). A part from an earlier version that uses one of them shows the step as failed. They're on the roadmap.
- **Shells round the inside of a corner** where a boss stands on the open face, where OpenCascade left it sharp: a shelled box with a boss comes out 0.5% lighter.
- **A smaller kernel to start.** The modeller starts on 7 MB of WebAssembly instead of 23 MB (2.0 MB compressed instead of 5.7), and loads about three times faster.
- **OpenCascade only for imports.** It's loaded the first time an import needs it: a STEP file DadCAD's own reader doesn't know, rebuilding a mesh as a solid, or a mesh import saved by an earlier version. What it reads is brought across to the new kernel and checked.
- **DadCAD's own sketch solver** replaces FreeCAD's planegcs (LGPL). On thousands of random sketches it solves everything planegcs did and more (started 100 mm off a known answer: 600 of 600 against 441), never by squashing a line or a circle to nothing, about 1.6× faster to solve and 11× faster to say what's still free. When it can't, it says why: "That would squash a line to nothing", exactly which constraint a repeated one repeats, or "Couldn't make that work with …". A point on a spline keeps its place along the curve as the spline is reshaped. The app is 484 KB smaller for it.
- The offline download is about 7 MB bigger for now, since both kernels are cached so imports work offline. It shrinks again when OpenCascade can go.

### Added
- **STEP files read by DadCAD itself.** Planes, cylinders, cones, balls, tori, turned and pushed surfaces and B-spline surfaces (OpenCascade's closed ones too), lines, circles, ellipses and splines, millimetres, inches or metres, and solids with hollows come in with the same faces and volume. Holes come back as real cylinders, so Hole and Thread tools work on them. Assemblies and anything unusual go through OpenCascade; a file neither can read whole says what wasn't understood.

### Fixed
- **Mesh import: a rebuilt solid with a face inside out** (a dome, now and then) comes across with every face turned the right way, so its volume and later steps are right.

### Faster
- **SMLib itself, made quicker** (two rounds of speed work on its own source, carried in WASMLib, against SMLib as NVIDIA ships it): a knurled knob builds 3.9× faster, engraved text 2.2–2.4×, a plate with 48 holes 1.7×, a box with every edge filleted 1.4×, a shell 1.3×, and a fine mesh of a filleted box 2×. Threads use WASMLib's own screw sweep: a tapped nut 2.6 s → 0.15 s, a bolt 1.9 s → 0.46 s. Every benchmark part comes out the same; SMLib's own test suite passes 127 of 127.

## v0.15.0 — 2026-11-08

Four snapping follow-ups from the roadmap. Moving a body lines it up with the others. Points snap along splines and stay on them. Where several snaps land on one spot you can pick the one you want. And on a phone, a magnifier shows what's under your finger.

### Added
- **Moving things lines them up.** Drag Move's arrows, or the position arrows of a new shape, text, a gear or a hole, and what's moving lines up with the other bodies: one of its corners, hole or arc centers or edge middles level with one of theirs along the arrow. Two boxes go flush side to side, and a post's center lines up over a base's middle. A dashed guide runs to the point it lines up with, and a tag says what it is ("Lined up with edge midpoint"). Dragging the dot, a point can land right onto another ("Onto corner"). Hold Alt (or Ctrl / ⌘) to move freely. There's a switch in Settings → Snapping.
- **Snapping along splines.** A point snaps anywhere along a spline, or where a line or circle crosses one, and keeps an On curve constraint that remembers where along it the point sits. Reshape the spline and the point follows the curve, taking the line ending there with it. Drag the point and it slides along the curve. Trimmed splines snap only along the part that's left.
- **Choose between snaps on one spot.** Where several snaps overlap (a line's end on another line's middle, a corner on a circle's quadrant), the tag counts them: *Endpoint · 1 of 3*. **Tab** steps to the next, and the last choice is none of them (what's underneath, such as the line or the grid). On a phone, hold your finger still and it steps through them about once a second; lift on the one you want. Lines meeting at a corner don't count twice: the corner is the corner.
- **A magnifier under your finger.** On a phone or tablet, while a finger places or drags a point in a sketch, a circle up and to the side of it shows that spot three times bigger, snap mark and all, with a crosshair on exactly where the point will land. It moves beside the finger when there's no room above. You can turn it off in Settings → Snapping.

### Changed
- Settings → Snapping has three new switches: *On splines*, *Line up when moving* and *Magnifier under your finger*.

## v0.14.0 — 2026-11-07

Dragging a size no longer waits for the full rebuild. While you drag, DadCAD shows a quick version of the cut, join or pattern made from the part as it's already drawn, and builds the exact part the moment you let go.

### Faster
- **Quick previews while you drag.** Drag an arrow, ring, grip or the move dot on a step that adds to, cuts into or overlaps a part — an extrusion, a revolve, a box or cylinder, holes, a sweep or loft, gears, hinges and snap-fits, a pattern, Combine, or text — and the model follows your finger using the shapes already on screen ([Manifold](https://github.com/elalish/manifold) does the cutting and joining). Let go and the exact part replaces it, the same as before. Time per drag step on a 2-core test machine, before → after:
  - a hole in a knob with a diamond knurl (real threads and knurls on): 1.4 s → 17 ms
  - a pattern of 100 pins, dragging the spacing: 282 → 7 ms
  - a boss on a plate with 48 holes, dragging its height: 146 → 14 ms
  - a pocket in a filleted bracket, dragging its depth: 92 → 15 ms
  - 12 or more ribs joined round a hub, dragging the count: 1.6 s → 0.64 s
  - a plate with 192 holes, dragging their diameter: 1.4 s → 0.42 s
  - text engraved in a plate, dragging its size: 426 → 235 ms (building the letters themselves still takes most of it)
- **What you see while dragging is drawn, not built.** Nothing is saved, exported or measured from it, and it's never used as the starting point for anything else. Typing a value still builds exactly, straight away.

## v0.13.2 — 2026-11-07

Easier on the battery: the view stops drawing when nothing moves, and an edit only sends the parts that changed.

### Faster
- **The view rests when you do.** It used to redraw 60 times a second even with nothing moving, for as long as DadCAD was open. Now it draws only while something changes (orbiting, an animation, a rebuilt part) and then stops: 181 redraws in 3 seconds of sitting still → none.
- **Edits only send what changed.** Every rebuild used to copy every part's mesh out of the background modeller and redraw it, even parts the edit never touched. Now an untouched part keeps what's already on screen. Changing a plate's size next to a knurled knob: 437 KB of mesh per edit → about 1 KB, and 147–176 ms → 118–120 ms per edit.

## v0.13.1 — 2026-11-07

A phone's Alt key: hold the Snap button and nothing snaps.

### Added
- **The Snap button** (phones and tablets): a small *Snap* with a no-sign over it, beside undo and redo. Hold it with one thumb while the other finger places or drags a point and the point goes exactly where the finger is — nothing snaps, not even to the grid (placing on a face, as with Alt, it skips the part's holes and corners and keeps to the grid). It lights up while held and goes back to idle when let go, so snapping is back for the next point. Works while sketching and while placing holes, shapes and text on a face. A touch on it is never taken for a pinch. It shows only while snapping is on (on a desktop, Alt / Ctrl / ⌘ still does this).

## v0.13.0 — 2026-11-07

Snapping, rebuilt. Sketch points find intersections, quadrants and tangents; lines line up with points you've passed over, run parallel or square to any line, or follow 15° steps; sizes snap equal to others or round from where the shape starts; and what's snapped is kept as constraints. Holes, shapes and text placed on a face snap to the part too.

### Added
- **More to snap to:** intersections (lines, arcs, circles, the axes and the part's edges), circle quadrants (kept on the circle and level or upright with its centre), the tangent point on a circle from where a line starts, and the part's edges to slide along. Corners and centres of the part's edges above or below the sketch, seen straight through it ("Corner (projected)").
- **Lining up as you draw:** pass over a point, then draw — dashed guides line you up level or upright with it; pass over a line and you can carry on along its extension. Two at once land on the crossing (a horizontal line ending exactly above a hole's centre).
- **Directions:** a line snaps parallel or perpendicular to any line (that line lights up), to 45° then every 15°, and tangent — touching a circle or leaving an arc's end smoothly. Horizontal, vertical and square-to-the-last stay first.
- **Equal and round sizes:** a line as long as another (the one before first), a circle the same size as another, a rectangle square — each kept with an Equal constraint. Otherwise lengths, diameters and rectangle sides round to the grid step counted from where the shape starts.
- **A mark for each kind of snap** (a square on an end, a triangle on a middle, a ring on a centre, a cross where things cross, a diamond on a quadrant, a tangent and a square-on mark) and the tag's words say all of it: *Horizontal · Lined up*, *Parallel · Equal length*.
- **Snaps hold steady:** what's snapped to stays a little past its reach, so it doesn't flicker on and off at the edge.
- **Hold Alt (or Ctrl / ⌘)** while drawing to put a point exactly where it is; a **Snap** button in the sketch toolbar turns snapping off and on.
- **Placing on a face snaps to the part:** holes, shapes, text, gears, hinges and snap-fits tapped onto a flat face land on a hole's or arc's centre, a corner, an edge's middle or the face's centre nearby. A mark and tag show it before the tap; point into a hole to land on its centre.
- **Dragging a point** in a sketch shows the same marks and guides, lines up with its neighbours, and can be dropped onto an intersection, a quadrant or a line's extension to join it there.
- **Settings → Snapping** has a switch for each: points (endpoints, centres, midpoints, intersections, quadrants, origin), along (lines and curves, axes, the part) and lining up (horizontal / vertical, angle steps, parallel & perpendicular, tangent, line up with points, equal sizes).

### Changed
- Suggested constraints (parallel, tangent, equal, square, quadrant) are added when they fit; if one would clash with what's already there, the shape is still drawn, just without it.
- Typing only a line's length keeps the direction it snapped to (parallel, tangent…).

## v0.12.2 — 2026-11-07

Mesh import: fillets left in the rebuilt solid are taken off it and put back as steps.

### Added
- **A second pass for fillets left in the solid.** Once the first round of fillets, chamfers, holes and threads is off and back on, the rebuilt solid itself is searched again (on its own faces, each one known exactly) for rounds that were missed, or that wouldn't go back on with the rest there. They're taken off it, the solid is built again without them, and they go back as steps of their own, ahead of the others: a round that runs into another one went on first when the part was drawn. This repeats while it finds more, up to three levels deep, and each level is checked like the first: the steps have to give back the very same solid. Phone holder: 5 fillets → 12, with none left in the solid (its clip's three roots, which wouldn't go back on before, go on first now); storage box: 9 → 18 (269 → 256 faces).

### Fixed
- **Two rounds that meet along a seam** (a lip's 1 mm edge round running into the 3 mm round at the wall's end) left the points along the seam with nowhere to go, so both stayed in the solid. The seam now folds into the edge between its two ends, and the corner each end goes to is where the most faces meet.
- **One fillet that wouldn't come out took every fillet with it.** When taking them out left a gap, all of them stayed in the solid; now just the ones whose points ended up at the gap stay, and the rest are tried again.

### Faster
- **Smooth patches are reused across every build of a part**, not only between the attempts of one build. The storage box's second pass builds in 2 s instead of 18 s; the keyboard stand keeps patches it used to run out of time for (1040 → 734 faces, same time).
- The second pass only looks for fillets and chamfers, checks them on their own before putting every other step back on top, and isn't started on parts that have already taken a minute (the storage base unit: 64 s → 56 s).

## v0.12.1 — 2026-11-07

Mesh import: parts that don't all run one way, fillets that wouldn't go back on, and big exports about twice as fast.

### Added
- **Parts that don't all run one way** come back as a main body pushed up in layers plus the pieces it leaves over, each its own sketch pushed along its own direction (or turned round its own axis, part of a turn too) — a plate with ribs across it is three sketches pushed three ways. Section curves that aren't lines or arcs become splines. Every candidate is still built and checked against the solid before it's used; the best (fewest sketches) that holds wins.

### Fixed
- **A fillet that runs on past the edges found for it** (round a clip and on down its neck) wouldn't go on: it's now tried again with the edges it runs into at its ends on the same face. The phone holder's clip and the cup holder's rounds come back as steps.
- **Ball caps** (domes and dimples on a face) are built from their parameters; on the storage base unit they came back as thousands of facets.
- **Layered parts were built wrongly** in the new decomposition (each layer a new body) — caught by its own check, so it just fell back.
- **The same mesh could come back differently** depending on how busy the machine was: region growing had an 8-second cutoff a big export could hit. It now finishes.

### Faster
- Merging faces on a finely cut mesh no longer works out every face's neighbours again after each merge (the keyboard stand: 38 s → 1.5 s for that step).
- Smooth patches that took are reused between build attempts instead of being fitted again; faces that can't be built are remembered from one round to the next.
- Small fillets and chamfers (under 0.1 % of the part) that still won't go back on are left sharp, with a note, instead of building and checking the whole part again; pockets on one face at one depth are one sketch and one cut.
- Storage base unit: 117 s → 65 s (and 832 → 492 faces); keyboard stand: 177 s → 127 s.

## v0.12.0 — 2026-11-07

Imported meshes come back as the steps that made them. When the part (with its fillets, chamfers, holes and threads taken off) is a sketch pushed up — in layers, with pockets cut into it — or a profile spun round an axis, it arrives as those sketches and extrusions, or that revolve, instead of an imported solid. Tested against ten real downloads (FreeCAD, Fusion and SolidWorks exports).

### Added
- **Base as sketches and extrusions.** Each layer's outline is a sketch pushed up (a boss where the outline changes), what's cut out of it a pocket sketched on the face it opens onto and cut down, and chamfers round its ends a chamfer step. Change a sketch or a distance and the part follows. Checked with DadCAD's own engine, surface against surface, before it's used; otherwise the rebuilt solid comes in as before.
- **Turned parts as a revolve:** one profile sketch through the axis, spun round it.
- **Tapped holes.** A threaded hole through a flat face comes back as a tapped Hole step (the thread matched to its standard), not a solid with a thread on the inside.
- **Through holes that stop:** a hole through one jaw of a clamp is cut to its depth, not "through all" (which would drill the other jaw too).
- **Chamfers on turned parts** (a cone between an end face and the round side) are found.

### Fixed
- **Imports that failed with an error** (a storage box, both clamp screws): triangles left out of every face crashed the pocket finder.
- **A thread found in a box.** Its rounded corners passed for a 105 mm thread with a 12 mm pitch. A thread now has to be about as deep as its pitch says.
- **Round faces in a hundred pieces.** A finely cut torus or ball came back as dozens of thin "cylinders" (a cap: 172 faces, now 6). Runs of slices are now fitted together, and a fillet bigger than the post it rounds (a spindle torus) is recognised.
- **Screws with run-out threads** wouldn't build (minutes, then a mesh). The bits where the thread runs out, its end reliefs and slivers of its crest are part of the thread now; a screw imports in about 5 seconds with its fillets and thread as steps.
- **Faces split off a fillet's foot.** Facets whose corners lay on a curved face but whose middle didn't were handed to it, which spoiled the face.
- **One face that wouldn't build dropped every fillet.** The blends beside a face that failed stay in the solid and the rest are tried again; a step of several edges that fails is retried edge by edge.
- **Lines between faces turned on one lathe** (a shaft, its shoulder fillet and the ball on its end) are set onto exactly one axis.
- **Threaded parts were checked against an estimate** of the thread's volume; they're now checked against the solid as found.

## v0.11.3 — 2026-11-06

Very finely cut CAD meshes (a FreeCAD 3MF at its finest, say) are rebuilt as solids instead of being given up on.

### Fixed
- **A fine CAD mesh was mistaken for a sculpture.** When rounded edges are cut into thousands of near-flat slivers, the region growing took them for organic surface and stopped, so most of the part stayed unrecognised and the import fell back to a mesh. A mesh with a good share of plain flat faces is now treated as CAD, and its planes, cylinders, balls and tori are found (a 155k-triangle keyboard stand: 83% → 99.8% recognised).
- **Faces failed where a fillet meets its wall tangentially** — the corner was worked out from two surfaces that touch, which put it 0.1–0.5 mm off. Tangent neighbours now only nudge the point.
- **Wild boundary curves.** Curved edges are fitted to evenly spaced points and checked against the mesh; one that strays falls back to straight segments, instead of making the faces round it invalid.
- **Pinholes left after taking fillets out** are closed, so the base solid seals.
- **"Load as a mesh" never arrived for big meshes**: sewing 150k triangles took minutes. A clean closed mesh is now built straight from its shared edges, about 3× faster.

### Changed
- For a mesh cut so finely that putting its fillets and holes back as steps would run out of memory, they stay part of the solid (you're told), and the solid is still made.

## v0.11.2 — 2026-11-06

OpenSCAD's `minkowski()` and `resize()`, made natively.

### Added
- **`minkowski()`** — with a sphere, the rest is grown by its radius: real round edges and ball corners (the classic rounded box), exact; with an upright cylinder on an upright shape (a box, a cylinder, a plain extrusion), its corners are rounded and the cylinder's height added, exact; in 2D with a circle it's a true round offset, and any 2D shapes sum as polygons; convex 3D shapes (cubes, polyhedra, hulls) sum exactly by their points. It lands where OpenSCAD puts it (an outside shift counted once). Other 3D combinations are turned away with the reason.
- **`resize()`** — scaled to the size asked about the origin, as OpenSCAD does, `auto` (all or per axis) included, from the shape's exact extent (balls, cylinders, extrusions worked out, not sampled). 2D too: a resized circle is an ellipse.

## v0.11.1 — 2026-11-06

OpenSCAD's `offset()`, `text()` and `hull()`, made natively.

### Added
- **`offset()`** — `r` (round), `delta` (sharp) and `delta` with `chamfer`, growing or shrinking; scaled along with its shape.
- **`text()`** — DadCAD's font at OpenSCAD's size (the em is size ÷ 0.72), with `halign`, `valign` and `spacing`. Text, and anything 2D with text in it, is worked out as polygons (fast even through offsets and differences) and made into flat faces.
- **`hull()`** — in 2D, exact: a hull of circles has true arcs (a slot, a rounded rectangle). In 3D, a hull of upright cylinders, boxes and plain extrusions along one axis is exact too — the rounded plate made as a hull of four cylinders has real round corners; any other 3D hull (balls, a cylinder and a ball…) is built from finely spaced points with flat facets.

## v0.11.0 — 2026-11-06

Open OpenSCAD files.

### Added
- **OpenSCAD import:** a `.scad` file (Import → From a file, or *Open…* on Your parts) is run by DadCAD's own interpreter and built as real solids — round things truly round, holes real cylinders. Variables, modules, functions, `for` loops, list comprehensions, `let` and recursion all run; it makes `cube`, `sphere`, `cylinder` (few-sided `$fn` prisms included), `polyhedron`, `square`, `circle`, `polygon`, `linear_extrude` (twist and taper), `rotate_extrude`, every transform and boolean. A scaled sphere is an ellipsoid and a scaled cylinder an elliptic one.
- **The file's Customizer is the step's panel:** ranges are sliders, lists are menus, `true` / `false` are switches, `/* [Groups] */` are headings, and the comment above each value is its label. Any number can be one of the part's variables.
- Files that use what DadCAD can't make yet — `hull()`, `minkowski()`, `offset()`, `text()`, `resize()`, `import()`, `include` / `use` libraries — are turned away before anything changes, with what and on which lines.

## v0.10.3 — 2026-11-06

Icons with real shading, and a round of them redrawn to look like the thing.

### Changed
- **Shaded icons:** the icons' faces are now soft gradients instead of flat tones — tops lit, sides falling into shade, round things (cylinders, cones, balls, the torus) shaded round. One shared set of gradients is put in the page once and every icon refers to it, so repeated and hidden icons never clash; the colours are theme variables, so light and dark each get their own.
- **Redrawn:** Sketch (a pencil drawing a curve on a sheet of paper), Torus, Extrude (a sharp-edged block and its arrow), Revolve (a turned vase, its axis and the turn round it), Text (a capital A), Round for printing (a block with every edge rounded, no bed), Delete bodies and Suppress (the part with a big ✕ / ⊘ badge beside it rather than over it), Create (a plain block), X-ray (a threaded hole seen through its block), Gear (a real helical gear), Knurl (an even diamond knurl), Hinge, Library part (a Raspberry Pi-style board), Print Check (a close-up of the nozzle laying a bead) and Print aid (an overhang held up by supports).

## v0.10.2 — 2026-11-05

New type, and the icons redrawn as clear ink-and-pencil drawings.

### Changed
- **Geist, with Geist Mono for values:** the whole interface is set in Geist; every number you read or type — fields, the values on the model's arrows, dimensions, the keypad, Mass & Size, shortcut keys — is in Geist Mono, so digits line up and read as measurements.
- **Icons redrawn, ink and pencil:** every tool icon now has dark ink outlines and flat, even pencil shading (white tops, light and mid-grey sides) — much higher contrast in light and dark (in the dark theme the ink and shading swap ends, chalk on slate). Sketch tools and constraints are flat, front-on drawings of what they do — a line between two points, a rectangle, an arc, ⊥, //, = — instead of marks on a tilted sheet. App, view and timeline icons are plain single-weight line drawings: ▶ and |◀ ▶| for play and stepping, three linked steps for the timeline (rolled back: the later ones dashed), faders for Parameters, a checklist for picks, a page with a folded corner, two sheets for copy — and Import, Export, Download and Upload are now four different arrows instead of four look-alike trays. Many solids are simpler and say more: Sweep is a round bar along an S, Mirror the part, its mirror line and its copy, Mass & Size a part on a scale, Snap-fit a hook on its base; threads and knurls are plain ink lines, gears have fewer, chunkier teeth.

## v0.10.1 — 2026-11-05

A new logo, grayscale 3D icons right through the app, a tidier Settings, and any printer's bed.

### Changed
- **New logo — "Sketch to Solid":** half a constrained sketch, half the finished part. A simpler version (heavier lines, only the outer points) is used at small sizes — the top bar, the 192 px app icon — and a full-bleed one for Android's adaptive icon and the iPhone home screen. The sources are in `assets/brand/`.
- **Grayscale, slightly 3D icons everywhere:** every tool, step, menu item, sketch tool and constraint is now a small isometric solid shaded in three greys, lit from the top left, with the part that matters picked out — in light and dark. The tiny control glyphs (close, tick, arrows, chevrons, the eye, the bin) stay as plain lines so they read at a glance.
- **Settings, reorganised into tabs:** **Printer** (printer & bed, nozzle, layer height, the check before exporting), **Display** (theme, button & text size, camera, orbit, thread detail), **Snapping**, **This part** (units, variables) and **About**. Each tab's settings sit in cards, one thing to a row with a line under it saying what it does; the dialog keeps one height as you switch tabs, and remembers the last one open.
- **Pick your printer for the bed size:** a list of common printers by maker — Bambu Lab (A1 mini, A1, P1S / P1P, X1 Carbon, H2D), Prusa (MINI+, MK4 / MK4S, Core One, XL), Creality (Ender-3 V3, K1 / K1C, K1 Max, K2 Plus), Elegoo (Neptune 4 Pro, Centauri Carbon) — plus plain sizes, or **Custom**: type the bed's width, depth and height. The export check offers the same picker when a part doesn't fit.

### Removed
- The Graphite redesign (v0.11.0) — this release carries on from v0.10.0.

## v0.10.0 — 2026-11-05

Every size on the model now has a shape that looks like what it changes, the tools with many sizes draw them as pictures in Parameters, and a touch test checks every control.

### Added
- **Rings for diameters.** A hole's Ø, a cylinder, prism, tube (two rings: outside and inside), cone (base and top), sphere (its outline), torus (round the ring, and a small ring round the tube), a gear's bore and a hinge's knuckle are each a ring on the round edge they size, on the rim that faces you. Its grip goes round to where the ring is seen side-on (where a drag moves it most) on whichever side is clear, and slides out of the way of other controls with a dashed line back. With a mouse, a ring big enough on screen can be grabbed anywhere along it (on a touch screen a drag on the part turns the view, so there it's the grip). A hole's ring sits on the bore itself — below a counterbore or countersink, not floating at the face.
- **A band for knurls and threads**, drawn round the shaft with the knurl's diamonds or ribs, or the thread's helix. Drag either end to make it longer or shorter there (the other end stays put) — with a mouse, the band itself to slide it along (on a touch screen a drag on the shaft still turns the view); a knurl has a tooth on the shaft's outline for its depth. Dragging an end of a full-length band makes it a partial one.
- **The rounding drawn across the corner** for Fillet, Chamfer (its bevel) and Round for printing (one each for upright, top and bottom edges), with the sharp corner it replaces dashed and a ball on a short stem to pull in for more or out for less. Rounding a corner in a sketch has the same ball.
- **− n + chips for counts**, a thumb's width each on a phone: a pattern's copies (both directions of a grid), a gear's teeth, a hinge's knuckles (odd numbers only), crush ribs and a prism's sides. Hold − or + to keep going; tap the number to type it.
- **Patterns show their copies:** a line through the row, ticked at every copy, with the spacing's grip on the last one (out of the copy, when it'd be inside it). A circular pattern short of a full turn has an arc you drag round to turn the copies further.
- **Tabs on planes:** Mirror, Split and an offset construction plane have a tab on the edge of their plane, dragged straight through it; Split now draws its plane too. The **Section view** has one as well — drag the cut through the part, or tap its tag to type where.
- **A caliper for Shell:** two jaws across the wall at the opening, the inner one the grip.
- **Arcs for turns:** Revolve shows the sweep from the profile round to the grip; Draft tips its first wall on its hinge, with the arc from upright; Teardrop's grip sits where the roof leaves the hole, its slope drawn dashed up to the point.
- **Corner grips:** Text grows from its own corner, its letters' box drawn round it; Scale has a grip on the far corner of the bodies' box, the box drawn at its new size.
- **Pictures in Parameters**, like the Hole's, for the sizes nobody drags — each value in a box by its line, tap the box or the line to type, the line lit while you do:
  - **Knurl:** the knob side-on with its real pattern (diamond or straight): pitch, groove angle, and a close-up of the teeth for the depth.
  - **Thread:** a few turns side-on — the shaft with a nut beside it, or the hole with a screw in it — with the major Ø, pitch and print clearance; a standard size shows its Ø and pitch, Custom lets you type them.
  - **Gear:** real involute teeth with a meshing rack tooth: the module (tooth spacing), pressure angle and backlash.
  - **Hinge:** a cut through a knuckle — leaves, pin, the gap round it: knuckle Ø, clearance and leaf thickness.
  - **Snap-fit:** the hook side-on: beam thickness, overhang, lead-in angle and root fillet, its catch drawn for the Hold you pick.
- **`npm run test:controls`**, a touch test of every tool's controls — on a phone upright and on its side, with Parameters open, and on a desktop: each control is what a finger gets where it's drawn, no two are too close to tell apart, a drag moves its value the way it shows, and a count's − and + change it by one.

### Changed
- **Knurl:** its three arrows (length, offset, depth) are now the band and its tooth; when a tool opens on a phone, what it works on is kept clear of the row of buttons along the top (a knurl's top used to sit under them).
- **Hinge** shows its length, width, knuckle ring and knuckle count on the model; **Snap-fit** its length and width — their other sizes are in their pictures in Parameters.
- Grips, shapes and tags are drawn in layers: a leader or stem never lies on top of another control's grip.
- **The banner across the top counts as covered**, like the panels: what a tool works on is framed below it. On a phone held sideways, a sketch now fits between the banner and the drawing tools (its corners used to sit under the banner, out of reach of Fillet).

## v0.9.8 — 2026-11-05

On-model controls rebuilt so they're easy to grab on a phone, and the Hole tool's sizes as a picture.

### Changed
- **Arrows, tags and the move dot no longer sit on each other, in any tool.** One layout pass now places every control on the model together. When an arrow would land on another arrow, the move dot, a tag, or a button over the view (view cube, undo / redo, the layers and timeline buttons, Parameters, the keypad), it slides out along its own line — or steps to the side if the line has no room — and a dashed line with a dot leads back to where it acts. Dragging still follows your finger exactly. On a phone, across 49 tool setups, no tap now lands on the wrong control (before: arrows under the move dot on holes, Ø arrows on top of each other on small holes, tags covering arrows).
- **Every arrow has a finger-sized target** along its whole length (44 px wide on a touch screen), not just its head.
- **Value tags find a clear spot:** never over an arrow, the move dot, another tag or a button, and they don't jump about while you drag.
- **Diameter arrows pick the side you see side-on**, instead of one pointing at you (which shrinks to a stub), and not one under a button.
- **The Hole tool shows two sizes on the model:** the hole's Ø and its depth. Head Ø, head depth, countersink angle, nut flats and the bearing seat move to the new picture in Parameters (below).
- **Diameters read Ø on the model** — *Ø4.5 mm* — for holes, cylinders, spheres, a torus's tube and a gear's bore.
- **On a touch screen the move control's X / Y / Z arrows start further from the dot**, so the dot and the arrows are each easy to hit.
- **Framing a tool leaves room for the arrows' tips**, so they don't end under the screen's edge.

### Added
- **A picture of the hole in Parameters**, drawn in section for the kind you've picked — simple, counterbore, countersink, nut trap, bearing seat, heat-set insert, crush ribs, threaded; through or blind, flat-bottomed or drilled to a point — with a dimension line for each size and its value beside it, like a drawing. Tap a value or its line to type it; the line lights up while you edit. Sized for a thumb on a phone, and in the dark theme too.

## v0.9.7 — 2026-11-05

A deep pass over every tool, on a desktop and on a phone, trying to break things.

### Fixed
- **A long press could choose a menu item by itself.** The menu opens under your finger, and lifting the finger ran whatever item landed there — a long press on a body hid it, a long press on a timeline step suppressed it. An item now counts only once a press starts on the menu.
- **An undone step came back after a reload**, and the sync icon wrongly said *Offline*. Undo, redo and cancelling a sketch now save as the newest version.
- **Dragging a size arrow replaced a variable with a number.** A width of `w` dragged 10 mm wider is now `w + 10`, so it still follows `w`.
- **Confirm with nothing picked added a broken or empty step** (a fillet with no edges, a hole with no points, a combine with no tools). The tool now stays open and says what's missing.
- **Combine couldn't be finished by tapping the model:** after you tap the body to change, the next tap goes to the tool bodies.
- **Delete with a face or edge selected deleted the whole body.** It now says faces and edges can't be deleted on their own.
- **Parameters fields vanished after the first change**, and the origin planes and a stray axis line stayed on the screen after cancelling a tool.
- **The timeline button hid under the banner or slid off the screen**, and undo / redo sat under the Inspect panels on a phone. Measure's highlights stayed after closing it.
- **Numbers:** `1e-6` was read as −5; in an inch part, `2 + 1mm` treated the 2 as millimetres, and a plain-number variable such as `w = 2` turned `w + 1` into 2.04 in instead of 3 in. `1in*2` was refused. A variable can now use one listed below it, and a variable named `pi` is yours, not 3.14. Variables that go round in a circle say so.
- **A rectangle drawn with both corners on the X axis disappeared.**
- **Fillets broke after small upstream edits** (a taller box, a boss added on top), with misleading messages.
- **Shell failed on everyday shapes** — a box with a boss, and a box with rounded edges (the usual enclosure). It quietly did nothing, or made a broken solid. Both now hollow properly, and a shell that can't be done says so.
- **Threading a tube filled its bore.** The bore stays open.
- **A step whose body was deleted earlier became a body of its own without a word** — it now says so. A cut or intersect that takes away a whole body says so too.
- **Odd values gave odd shapes instead of a message:** a zero or negative size on any shape, a 0° revolve, a gear with a huge print clearance or pressure angle, a variable-radius fillet that came out broken, a countersink angle of 1°, an unknown split screw. Each is now refused with a plain message, and the geometry library's own wording ("This object has been deleted") is translated.
- **Things that hung or took minutes now stop quickly:** an SVG path with a number after `Z`, a prism with 100 000 sides, a 50 × 50 pattern (the 200-copy limit now counts both directions), fit-to-bed on a tiny bed, 3MF and DXF files that include themselves, very large bodies. Joined patterns are built in one go, many times faster.
- **Damaged files no longer stop the whole model:** a sketch pointing at a missing point, a sketch on a face saved without its direction, broken bodies in Print check and Mass & Size, a measurement from nowhere, truncated SVG arcs, 20 000 nested SVG groups, odd DXF ellipses and splines.

### Changed
- **The action bar puts the actions first.** On a phone the step's sizes sit on their own row underneath, so Fillet, Chamfer and Sketch are never pushed off the screen; on a desktop, at most six actions show, with the rest under *More*. A new selection starts at the beginning of the bar.
- **On a phone, the first tap of a tool that's waiting for a pick also picks** (while Parameters tucks away), instead of only putting Parameters away. Later taps still only tuck it.
- **Parameters on a phone:** drag the handle up (or tap it) for a taller sheet, down to put it away. The timeline steps aside while a tool is open, and the docked keypad no longer leaves a strip of Parameters showing. Every value is listed, including the ones with a tag on the model, and the step's name goes at the end of the list.
- **A phone on its side** gets a keypad that fits (smaller keys), and turning the phone with the keypad open re-docks it.
- **Confirm puts the view back** to how it was before the tool zoomed in (unless you've moved it yourself).
- **Starting another tool while one is open** offers *Back to …* if the open one had picks in it, instead of losing them silently. With the keypad up, ✕ closes the keypad first.
- **Tools with nothing to work on** (Fillet, Hole, Shell, Measure, Section and the like on an empty part) say *Make something first* instead of opening empty.
- **New shapes, text and generated parts go beside the part**, not buried in it at the origin, and are named after the shape (*Box 2*). Pattern spacing starts from the body's size, so copies don't overlap.
- **Hole and Text frame the whole face**, and the camera no longer zooms in so close you lose your place.
- **Section view keeps the half that faces you**, so the cut is in view.
- **Sketching:** the drawing tools along the bottom count as covered space when framing a face; the size box docks at the top left on a phone, clear of the view cube; the spline's *Finish* is now *End curve* (Finish up top ends the sketch). Touch targets are bigger: timeline steps, the buttons in Bodies & Sketches, colour swatches, sketch size boxes, constraint badges and the keypad's variables.
- **Smaller fixes:** long names wrap inside their chips; the units dialog's buttons sit side by side; faded size tags stay readable; toasts no longer cover the banner; the export buttons come before the options; Measure shows ΔX, ΔY and ΔZ on their own rows with units; the view cube is dark in the dark theme; the move banner says *Done*, matching its button; the Embed option only shows for hardware holes; the shape picker fits on one row.

### Added
- **Mirror shows its plane, and Revolve its axis,** on the model while the tool is open.
- **Teardrop takes a tap on the hole's rim** as well as its wall.
- **Keyboard shortcuts list** — press `?` or F1. Ctrl/⌘+E exports, Ctrl/⌘+O opens a file. Command search finds *colour*, *rename*, *view cube*, *shortcuts* and more.
- **New failures are announced:** when a change breaks a later step, a toast names it with *Show* and *Undo*, and the timeline button gets a red dot.
- **A right-click on a timeline step** opens its menu at the pointer. With a mouse, the keypad shrinks to just the box (*Enter* ✓, *Esc* ✕, *Tab* next), with the number keys a tap away.
- **A dimension whose variable was deleted** keeps its last size and now says so.

## v0.9.6 — 2026-11-05

### Changed
- **Deleting a construction plane, axis or point no longer breaks what's built on it.** If a sketch, a shape placed on it, a mirror, split or pattern uses it, it goes from the view and the lists but is kept inside, so those steps and their bodies stay as they are (just as with a deleted sketch). It goes for good once nothing uses it. There's no warning dialog any more; the note says what kept working, and Undo still brings it back.

### Added
- **Restore** — long-press a deleted-but-kept sketch or construction item in the timeline to bring it back into view and the lists.
- **Restore what it's built on** — a step that fails because a sketch or construction item it uses is missing, switched off, or now comes after it gets a fix, in its timeline menu and in the banner while you edit it. It switches the item back on, moves it ahead of the step, or brings back one deleted earlier in the session, along with anything that item needs in turn. If the item was deleted in an earlier session it can't be found, and it tells you to edit the step to pick another.

## v0.9.5 — 2026-11-05

### Changed
- **On a phone, closing Parameters goes straight to the first size.** Whether you tap the model to tuck the panel away or close it with ✕ or the sliders button, the keypad opens on the first size tag the tool shows on the model (a chamfer's distance, an extrusion's depth), as if you'd tapped the tag. *Next* steps through the rest. If the tool has no tags yet (nothing picked), nothing opens.

## v0.9.4 — 2026-11-05

### Changed
- **Parameters open with every tool.** If a tool turns out to have nothing in it that isn't already on the model, it closes by itself.
- **On a phone, tap the model to put Parameters away.** The panel shrinks into the sliders button in the top bar, and the button pulses, so you can see where it went and what brings it back (a one-time note says so too). That tap only puts the panel away and doesn't pick anything; dragging still turns the view with the panel open.

## v0.9.3 — 2026-11-05

### Added
- **The view cube shows what a click will do** — point at it and the face, edge or corner under the pointer lights up marigold, fading in and pulsing gently, with a tooltip naming the view (*Top*, *Front Right*, *Top Front Right*); clicking flashes it. On a touch screen it lights up under your finger while it's down.

### Fixed
- **The view cube and the Fit and Home buttons jumped to the middle of the view in a tool.** They moved aside for a panel whenever a tool was open, even with Parameters closed (as tools now start). They now move only while a panel is actually open on the right, and slide back when it closes.

## v0.9.2 — 2026-11-05

### Added
- **Orbit setting** (Settings → Orbit, or *Classic orbit* in the command search) — choose how dragging turns the view: **Object Oriented** (the default, as in v0.8.1: it turns round the object or feature under your finger) or **Classic**, which always turns round the middle of the view like a turntable and never moves it. Remembered on each device.

## v0.9.1 — 2026-11-05

### Added
- **Threads adjusted for your printer too** — the export setting now has a *Thread Tolerance Adjustment*: every thread in the STL or 3MF (Thread steps and tapped holes) is built with that much more clearance per side, on top of the clearance it was designed with. The design keeps its sizes and STEP stays exact.

### Changed
- *Compensate holes for my printer* is now **Automatically Adjust Tolerances for My Printer**, and its *Widen holes by* is **Tolerance Adjustment**. When you export, a note says how many holes and threads were adjusted, and by how much.

## v0.9.0 — 2026-11-05

### Added
- **A quick check before exporting** — STL and 3MF exports run a short checklist first: a closed solid, no overlapping bodies, no walls too thin for your nozzle, nothing that needs support, a sensible size (a part a couple of millimetres across was probably drawn in inches), fits your printer's bed, no text too small to print. All green goes straight through. Otherwise each line has a fix — *Join them*, *Scale ×25.4*, *Fit to bed*, *Show me* — and *Export anyway*. Settings has a new *Your printer* section (bed size, nozzle, layer height, and this check on or off).
- **Layer lines and loads** (Print check) — the layer lines are drawn on the model as it sits, every layer when you're close, every 5th or 10th further out. Mark a **pull**, **bend** or **twist** on a face and DadCAD says whether it runs along the layers (the strong way) or across them (it can split along a layer line), with *Turn it* to lay the part the strong way. *Find best orientation* puts strength first when there are loads.
- **Paint** (Modify › Faces, a face's action bar, or a body's menu) — colour faces or whole bodies from a row of filament colours (or any colour). It's a step in the timeline, and the paint travels with the body through moves, patterns, mirrors, joins, scaling and print orientation.
- **Multi-colour 3MF** — bodies and painted faces of more than one colour export as a 3MF colour group (for viewers and Cura), and every triangle is also painted the way PrusaSlicer, Bambu Studio and OrcaSlicer read it, so each colour lands on its own filament. The Export dialog numbers the colours as filaments.
- **More connectors across a split** — Split Body can add **dovetail keys** (bowtie recesses across the cut, and the keys to print and tap in) or **screws into heat-set inserts** (an insert hole in one piece, a counterbored clearance hole in the other; in a hollow part, bosses grow from the walls to hold them). **Fit to bed** cuts a part too big for your printer into equal pieces that each fit, turned a quarter if that makes fewer, with the same connectors.
- **More holes** — **thread-forming lobes** (three ribs a screw cuts its own thread into), **square press-fit** holes, and **block magnet** pockets (10×5×2 to 40×10×4, with a fit allowance).
- **Avoid supports, new fixes** — **pillars** under a long bridge (as many as needed to bring each span under 10 mm), a **45° slope** under a flat overhang with no wall to grow from (with a post under it when it's high up), and **chamfer the rounds underneath**: fillets facing down turn into chamfers of the same size, while the rest stay round. Fillet has the same switch, *Chamfer the edges underneath*.
- **DXF and SVG** — *DXF / SVG* in the sketch toolbar brings a drawing in at true size as lines, arcs, splines and points (DXF lines, arcs, circles, polylines with bulges, splines, ellipses and blocks; SVG paths, shapes and transforms), asking for the units when the file doesn't say. Select a sketch or a flat face and *DXF / SVG* saves it as a DXF, an SVG outline, or a filled SVG with its holes cut out.
- **Scale** (Modify › Bodies, or a body's menu) — make bodies bigger or smaller by a factor, about their base or the origin.
- **Photo underlay: the paper is found for you** — *Straighten* finds the sheet the part is lying on and puts the corners on it (drag one to fine-tune with the magnifier, or tap them yourself if it isn't found). Its edges, found by edge detection, also give the **lens's bulge** (barrel distortion), which is taken out along with the camera's angle. More paper sizes (Letter, A4, Legal, A5, A3, card), picked from a list and remembered.
- **Mesh import** — STL and OBJ files ask what units they're in, showing the size each choice gives, with the likely one picked (a 2 mm part was probably inches). 3MF objects come in where they sat on the build plate (each object file, components and all). Freeform areas are rebuilt as a few smooth surface patches instead of thousands of facets; **pockets and slots** come back as a sketch and a cut, and **unequal chamfers** as two-distance chamfers.
- **Two-distance chamfers and variable fillets** — Chamfer's *Two distances* (and which face the first runs along); Fillet's *Radius changes along the edge*.
- **Tests on every push** — engine tests (modelling, export, mesh import, connectors, paint, supports, DXF / SVG, paper finding) and a Playwright smoke test (sketch → extrude → fillet → export, on a desktop and a phone) run in CI.

### Changed
- **Avoid supports, redone** — a count of the spots and one *Fix all* button up top; the spots it can fix listed apart from the ones only turning the part will fix (with a way to Print check); each row short, with the why when you tap it; the first-layer chamfer moved to *Nice to have*.
- **Avoid supports finds more, and less wrongly** — an overhang hanging from a round stem (a cap, a mushroom) is a ledge with a fill now; rounds along top edges are no longer counted as overhangs; slivers a fill leaves behind aren't flagged; a 45° slope at a 45° limit isn't shaded as an overhang.

### Fixed
- **Pattern and mirror copies keep Split Face lines**, so a later step can't merge a copy's split faces back together.
- **Quick-look thread lines and Split Face lines stayed behind when a print orientation turned the body** — they turn with it now.

## v0.8.1 — 2026-11-04

### Added
- **Every sketch constraint has a badge** beside what it holds — Join, On line, Midpoint and Lock included, which used to be invisible. Tap one to select just it: what it holds lights up, the banner says what it does in plain words (*"On line: this point stays on the line (it can still slide along it)"*), and *Remove* takes away only that one; a dimension also has *Change*. Badges keep clear of points, dimensions and each other, and wait for you to zoom in on lines too short to tell apart. *Constraints* in the sketch toolbar turns them off (only those on what's selected show), remembered on the device.
- **Drag to connect** — drop a dragged point on another point, the middle of a line, or a line, circle or arc, and it's joined there. A green tag by your finger says what letting go will do.
- **"Why won't this move?"** — when a drag is held back, the constraints holding it flash red and a tag names them (*Held by 20 mm · Lock*; *it can only slide along it*). After you let go the banner explains, with a button to remove each. Trying to drag the origin or projected geometry says why it can't move.
- **Disconnect** — select a point (or a line) and take it apart where it's joined: a shared corner becomes separate ends, and Join, On line and Midpoint constraints on it go.
- **Next on the keypad** (and `Tab`) — a key just above ✓ (now two keys tall) that steps to the tool's next size tag on the model, the sketch's next dimension, or the next number box in the panel, keeping what's typed so far.
- **The view keeps what you're typing in sight** — when the keypad opens or moves on to the next value, the view slides (or, if it must, backs off) just enough to show the size's tag and what it changes above the keypad; if they're already in view, nothing moves.

- **Snaps say what they are** — a tag by your finger or pointer names what it's snapped to (*Endpoint, Midpoint, Center, On line, Origin, Horizontal, Vertical, Perpendicular*). Sketching on a face of the part, it also snaps to the model under it: **hole centers** (and round bosses' and arcs' centers), **corners, edge midpoints and face centers**. Lines snap **square to the line before them**, or to **meet another line at a right angle** (adding the Perpendicular constraint).
- **Sizes of what's selected** — in a sketch, a selected line, circle or arc shows its length, diameter or radius as a dashed tag: tap it to type the exact size, and it becomes a dimension. In the model, selecting a face or an edge puts the sizes of the step that made it in the action bar (a box's width, depth and height; an extrusion's distance; a hole's diameter and depth; a fillet's radius) — type a new one and that step changes.
- **Extrude on Auto** (new extrusions start on it): a new body when it touches nothing, joined when pulled out of a face, cut when pushed into the part. The panel says which it's doing; New body, Join, Cut and Intersect are still there to pick.

### Changed
- **Double-click (or double-tap) a face or plane to look at it square-on**, zoomed in to fill the view, instead of opening a sketch straight away. It stays selected: *Sketch* is first in the action bar.
- **Deleting a sketch keeps what was built from it.** A sketch an extrusion (say) is built from goes from the view and the lists, but stays inside the step so the body stays as it is — edit the step to change it. It goes for good once nothing uses it; in the timeline it shows dashed. No more warning dialog.
- **Menu items Have Every Word Capitalized.**
- **The timeline button is marigold while the timeline is showing** (and plain while it's hidden), like other buttons that are on.
- **Constraints say why, and won't tie a knot.** One that clashes with constraints already there is turned down by name (*"That clashes with Horizontal — both can't be true at once"*) — including ones the solver would only satisfy by squashing a line to nothing — with *Replace* when swapping them out would actually work. One that repeats what's already held is turned down too (*"Already held that way — by Horizontal"*).
- **Join makes two points one** (as drawing from a point does) instead of holding two points together; the chip is called *Join*, and every constraint chip says what it does when you hover it. *Lock* has a padlock.
- **Selecting a point or a line says what holds it** (*"Point where 2 lines meet · held by Lock"*).
- **The keypad no longer has the row of W / H boxes above the value** (the sketch's size tag already shows them all); the value box says which one you're typing (**W 25**), and only that box is lit in the tag.
- **The view frames what you're working on — and otherwise stays out of the way.** Opening a tool (or editing a step from the timeline) frames exactly what it works on — the edges and faces it was given as they were before it changed them, the sketch it builds from, where it adds or cuts material, its arrows and their size tags — with a little of the part round it for context. The framing is worked out precisely for the camera's perspective and the part of the view no panel covers.
- **It turns only when it has to, and as little as it can:** when the work is hidden, edge-on, or — for depth, like an extrusion or a hole — seen dead on, the view turns to a comfortable three-quarter angle, leaning the way you were already looking and keeping the world the right way up (it only looks up from below at something facing down). If the work is already in view at a workable size, nothing moves; if it's just off to one side, the view slides without zooming.
- **It backs off when you take over.** Once you orbit, pan or zoom during a tool, it stops following the preview, and Cancel leaves the view where you put it (otherwise Cancel puts it back exactly as it was). It never moves under a finger, and a preview that grows out of view is followed by zooming out — never in.
- **Sketching:** a sketch opens square-on, centred on what's drawn in it, or on the face it's on. Double-tapping part of a big face while zoomed in keeps your zoom and centres where you tapped (kept on the face), rather than throwing you out to the whole face. Finishing a sketch goes back to exactly where you were when the sketch shows well from there; otherwise it turns and frames the sketch, ready to extrude.
- **Orbit turns round what you grab.** Start a turn on (or just next to) an object that's in view and it turns round that object's middle, like turning it in your hand; zoomed in on part of something bigger, it turns round the middle of the feature you grabbed — a hole, a boss, a face — and on a face that runs off screen, round the point you grabbed. Sketches and construction geometry turn round their middles too; on empty space it turns round the middle of the view. A small marker shows the turning point while you turn. **Zooming goes towards the point of the model under the pointer**, so navigating feels anchored to the part.
- **Smoother moves:** camera moves take as long as they need (short for a nudge, longer for a turn), zoom at an even rate, and the model glides aside as a panel opens instead of jumping.
- **Fit** (button and Shift+F) frames what you're working on — the open tool, the sketch or the selection — and fits everything on a second tap. Undo, redo and the timeline slider only reframe when the model has gone from the view.
- **The timeline opens scrolled to the latest steps.**

### Fixed
- **Fillets and chamfers next to earlier ones** — rounding or beveling an edge that runs into an earlier fillet or chamfer (a box's side edge after its top edges were rounded) failed. Now DadCAD builds the new one first and the earlier rounding over it, as you'd reorder by hand, for any mix of fillets and chamfers — and moves later ones round too when they need it.
- Picking a round edge at the point where it starts (where a cylinder's seam meets it) said the edge wasn't found.
- The sketch's constraint chip no longer stays by Undo after leaving the sketch.

## v0.8.0 — 2026-11-04

### Added
- **How constrained a sketch is**: what's fixed in place turns green, and a chip by Undo says how many ways the sketch can still move ("3 free") — tap it to light up in blue whatever can still move. "Fully defined" when nothing can; "1 repeated" when a constraint says again what others already fix (tap to select it for deleting).
- **Hardware and board library** (Create › Library): socket head screws, hex nuts and washers (ISO M2–M8), heat-set inserts, disc magnets, ball bearings, and boards — Raspberry Pi 4, 5, Zero 2 W and Pico, Arduino Uno and Nano, ESP32-DevKitC, D1 mini, LM2596 buck converter — sized from the standards and the makers' drawings. Each comes in as a reference body to design round; a board can stand on printed standoffs with pilot holes for its screws.
- **Reference bodies** — mark any body *Reference (don't print)* from its menu (or the command search): it's drawn ghosted with fainter edges and a *ref* tag in Bodies & Sketches, and it's still there to design around, snap to, measure and check overlaps and print-in-place gaps against — but it's never exported, and Print check, orientation and Avoid supports leave it out.
- **Compensate holes for my printer** — a switch in Export: turn it on and set how much printed holes come out small (0.2 mm to start). Every round hole in the STL or 3MF is widened by that much on its diameter — through holes, blind holes and both sizes of a counterbore, across faces split by the model — while the design keeps its true sizes and STEP files stay exact. Bosses, shafts and rounded inside corners are left alone. It's remembered on each device.
- **More ways to fasten and press-fit** — Hole's *Kind* is now a list with seven new kinds: **press fit with crush ribs** (a roomier hole with ribs that crush as the part goes in, so the wall doesn't split), **press fit hexagon** (flats grip, corners give), **self-tapping screw** pilots (M2–M5), **dowel pin** holes (Ø2–8, press fit), **magnet pockets** for common disc magnets (5×2 to 20×3, a hair deeper so they sit flush), **bearing seats** (608, 625, 688, 6800-series and more — a press-fit seat, with a hole through that clears the inner race) and **slots** for adjustment (length and angle).
- **Split with connectors** — Split Body can add connectors across the cut so the pieces line up when glued: **pegs** on one piece into clearance holes in the other (pegs a touch shorter so the faces close), or **dowel holes** in both for separate pins (it says how long to cut them). Size, depth, how many and the hole clearance are yours; DadCAD places them where the cut has wall round them, spread as far apart as it allows, and says if there isn't room.
- **Embed hardware with an automatic pause** — turn on *Embed* on a Hole (a magnet pocket, a nut trap, a bearing seat, any blind hole) and print over it: Export works out the layer to pause before — the first one that starts at or above the pocket's top, for your layer height — and writes the pause into the 3MF the way PrusaSlicer reads it (open the file as a project; the message on the printer says what to drop in). Bambu Studio and OrcaSlicer only take pauses from their own project files, so Export lists each height to add there by hand, and warns if nothing is printed over a pocket yet.
- **Thin walls & details** (Inspect) — shades the part for your nozzle (0.25–0.8 mm): red where a wall is thinner than one line (it won't print), orange where it's one line wide (prints, but fragile), magenta where a gap is narrower than a line (it'll close up), with how much of each and *Show me* to fly to the worst spot. Text that's too shallow to survive (engraved under 0.5 mm, raised under 0.4 mm) or too small (under 3 mm tall) is listed too, with a one-tap fix for the depth.
- **Round for printing** (Modify › Edges, or a body's menu) — one pick rounds a body the way it prints best: upright edges filleted, edges along faces that point down chamfered at 45° (a fillet there would be an overhang), top edges filleted, and a small chamfer where it sits on the bed against elephant's foot — each size its own (0 leaves them sharp). It works on the part as it sits, Z up, and any edge that won't take the size is left sharp and counted.
- **Version stamp** (Create › Features) — engraves the part's name, revision and date on the face you pick, e.g. *Bracket r2 2026-11-03*, so printed revisions can be told apart. Each export after the part has changed moves it to the next revision, dated that day, and the stamp is rebuilt before the file is made; exporting the same design again keeps its revision, and undo doesn't take a revision back. The text is ordinary — `{name}`, `{rev}` and `{date}` can be moved around or mixed with your own words.

## v0.7.2 — 2026-11-03

### Added
- **Double-click to sketch** — double-click (or double-tap) a flat face of the part, or a construction plane, and a sketch opens on it straight away. On a round face it says sketches go on flat faces.

### Changed
- **The timeline starts hidden** — the model gets the whole view; tap the history-clock button at the bottom right to show the timeline (and again to hide it). Whichever you pick is remembered on that device.

## v0.7.1 — 2026-11-03

### Added
- **Show or hide the timeline** — a timeline button at the bottom right of the view folds the timeline away so the model gets the room, and brings it back (its icon is a history clock — a clock face with time turning back round it; it turns marigold while the timeline is hidden). It's remembered on each device, keeps clear of the action bar and side panels, and is in the command search too (*Hide timeline* / *Show timeline*).

## v0.7.0 — 2026-11-03

### Added
- **Construct: construction planes, axes and points** — a new **Construct** button on the rail with three groups. *Planes:* Offset Plane (from a flat face, an origin plane or another construction plane), Plane at Angle (hinged on an edge or axis; a positive angle opens it like a lid off the face the edge borders), Midplane (halfway between two faces, or splitting the angle between two that meet), Plane Through 3 Points and Tangent Plane (touching a shaft or hole, turned round it). *Axes:* along a straight edge or down the middle of a hole, shaft or round edge; through two points; square to a face (where you tap it, or through a point); where two planes meet. *Points:* at a corner, an edge's middle or a round edge's centre; halfway between two points. Pick what they're built on in the model (corners can be picked now too, and are found again when the part is resized), or from quick choices in the banner (X / Y / Z axes, the origin, other construction geometry); an offset's distance is on the model as a drag arrow, and Plane at Angle and Tangent Plane turn with the same curved arrow as rotations (dashed circle round the hinge or the round face's axis, value tag to tap and type). They're drawn in violet, follow the model when it changes (a plane on a face moves with the face), and can be hidden or shown in Bodies & Sketches.
- **Construction points as pivots and centres** — Move can turn about a construction point instead of a typed pivot, and a circular Pattern can run round one instead of a typed centre (pick it under *Pivot* / *Axis through*, or have the point selected when you open the tool).
- **Project construction geometry into a sketch** — the sketcher's Project tool takes construction planes, axes and points as well as model edges and faces: a point comes in as a fixed point, an axis as a line (or the point where it goes straight through the sketch), a plane as the line where it cuts the sketch. They stay linked, so they move when the construction geometry does (and say so if it's deleted or no longer crosses the sketch).
- **Building on construction geometry** — sketch on a construction plane (and put shapes, text, holes, gears, hinges and snap-fits on one): they follow the plane wherever it goes. **Mirror** and **Split Body** take a construction plane as well as XY / XZ / YZ; **Pattern** (rows and circles), **Move**'s turn and **Revolve** take a construction axis. Tap a construction plane or axis for Sketch, Mirror, Split or Pattern round; deleting one that other steps are built on asks first (or hides it instead).

### Changed
- **Tutorials are paused for now** — the Tutorials item in the File menu and the Tutorial button on the start screen are greyed out and say *Coming soon* (on hover, or when tapped); a tutorial left part-way through no longer reopens. They'll come back once the rest of DadCAD has settled.
- **The File menu is under the logo** — tap the DadCAD logo at the top left for Your parts, New part, Export, Share link, Import and Tutorials. The File button is gone from the rail and the bar, so the others move up, with Construct in its place.
- **Rotations wrap round at a full turn** — turning past 360° with the curved arrow carries on from 0° (370° reads 10°), and the same going the other way (−370° reads −10°); a whole turn either way is 0°. The curved arrow starts over at the same moment, growing again from 0° the way you're turning. Typed rotations and the + / − steppers wrap the same way, in Move and in the Rotate of shapes, text, gears, hinges and snap-fits, and Print orientation's Turn by. A rotation written with a variable (`ang*2`) is left as written, and angles that mean a full circle — Revolve, a circular pattern's total angle — are unchanged.
- **A tidier README** — features grouped and ordered from what everyone uses first to the specialist tools, each group with its own screenshots of real parts (a Raspberry Pi case, a shelf bracket, an M10 bolt and nut, gears and a hinge), made by one script, `scripts/screenshots.mjs`.

### Fixed
- **The loading spinner in a tool or the sketcher** — it was pinned to a fixed spot that landed it on the edge of the red ✕ in the top-left corner. It now sits just after the tool's name, the way it sits after the part's name the rest of the time.
- **The curved rotate arrow no longer flips across its circle** — it keeps to the top of its circle as you orbit, but tilting the view past the turning plane used to make it jump from one side of the circle to the other. It now glides smoothly round the circle to its new spot instead. Its value tag also keeps clear of the X / Y / Z buttons under the dot.
- **The rotate value's tag no longer jitters while you orbit** — it hung off one of the curved arrow's sample points, and rounding could add a sample from one frame to the next, so it hopped a pixel or two along the ring. It now sits on the arrow's exact middle (or tip), as steady as the move arrows' tags.
- **Section view through holes, posts and threads** — a cut straight through a hole's or post's axis, or through the middle of a symmetric part (where the slider starts), could fill in the whole outline, hollow inside and all; and a cut along a thread could leave a wedge sticking out of it. The cut faces now come out right wherever the plane sits, and the cut area with them.

## v0.6.0 — 2026-11-03

### Added
- **Meshes become editable parts** — importing an STL, 3MF or OBJ now rebuilds it into a real solid: its flat, round, conical, ball and torus faces are recognised and rebuilt exactly, so you can push/pull, sketch on and measure them. Fillets, chamfers, holes (plain, counterbored, countersunk; through, flat-bottomed or drill-pointed) and ISO threads are taken off the solid and put back as steps on the timeline — change their size, or delete them. Every result is checked against the mesh with DadCAD's own engine before it's added, so it always matches; anything that won't go back on cleanly stays part of the solid. Small gaps are closed and flipped triangles fixed on the way. No settings: you see the progress, then a summary of what was found, with **Keep as mesh instead** if you'd rather. Sculpted and scanned shapes stay meshes. Built on a TypeScript port of Unfacet's recognition engine; it runs on the device, offline.
- **Imported threads come back as real thread sizes** — a thread found in a mesh is matched to the closest standard size across ISO metric (coarse and fine), UNC and UNF, by its pitch first and then its diameter, allowing for the clearance it was printed with (a shaft a little under size, a hole a little over). It comes in as a *Thread* step exactly as if you'd made it with the Thread tool — e.g. *Internal thread M8x1.25*, *Thread 1/4-20 UNC*, *Thread M10x1.25 LH* — with that clearance read off the mesh, so swapping to another size or a looser fit is one tap. Coarse wins over fine on a tie, and the drawing's units break a close call between metric and inch sizes (M5×0.8 vs #10-32). Anything no standard size fits stays a custom thread at its measured diameter and pitch.
- **Flat-bottomed holes** — blind holes can have a flat floor instead of a drill point (a toggle in Hole).

### Changed
- **The rotate arrow lies on its circle in 3D** — the curved arrow (band and heads alike) is now laid out in the turning plane on the same dashed circle, and foreshortens with it exactly, so it shows which way the part will actually turn from any view. It no longer flattens into an on-screen curve as the plane turns edge-on; instead it slides from the circle's top toward its nearest point so it never folds back on itself. While you drag, it grows round that circle from where you grabbed it. Seen edge-on, it's dragged along the line the circle makes on screen, and its value tag keeps clear of the arrow and the dot.
- **Faster mesh import** — recognising faces, finding threads, welding and checking the result are all quicker (a part's faces and steps come out exactly as before). OpenCascade for the import starts loading while you pick the file, and is kept for the next one, so it's ready when the file arrives.
- **Faster hole patterns** — a Hole step with many points builds the hole once, copies it to each point and cuts them all in one go, instead of joining the holes one by one. A grid of 100 countersunk holes went from about 6 s to 1 s; tapped holes, counterbores, nut traps and inserts speed up the same way, with identical results.
- **Calmer timeline icons in dark mode** — the marigold tiles behind each step's icon are toned down so they don't pull the eye.

### Fixed
- **Imported bolts no longer sprout stray chamfers** — a plain shank beside a finely meshed thread was read as a ring of flat faces (and their edges as chamfers), because how finely the thread was meshed set the bar for the whole part. Threads are now left out of that, so the shank comes back as one round face and the step beside the thread as one flat face: a re-imported bolt is its head, shank and one *Thread* step.
- **Imported threaded parts export with their threads** — an axis fitted from a mesh sat a hair (a few hundredths of a degree) off the part's own directions, which could make the real thread fail to build and the part export empty. Round faces and threads within a fraction of a degree of a flat face's normal, or of X, Y or Z, are now set exactly square to it, which also lets some cones and holes that used to fall back to small flat facets come back as real faces.

## v0.5.2 — 2026-11-03

### Changed
- **Rotate controls in 3D and in colour** — turning, the curved arrow, its value tag and its axis are coloured for the axis it turns about (X red, Y green, Z blue, any other direction purple). The whole circle it turns along shows faintly, dashed, lying in its plane, and the axis itself runs through the middle as it really lies in space — its + end marked, the other half dashed. Seen end-on, the axis becomes a dashed ring round the dot.
- **The move dot is the rotate button** — with the move arrows out (in Move, or in any tool after tapping its move dot), the dot in the middle now shows a rotate icon: tap it to turn with the curved arrow, and it becomes a red ✕ that goes back to the arrows. The separate turn button is gone. In tools other than Move, a move is finished from the top bar or the keyboard: **Done** (Enter) keeps it, **✕** (Esc) puts it back where it was — then the tool's own arrows return and Confirm confirms the tool as usual.
- **Move arrows show their true direction in space** — the X / Y / Z move arrows are now foreshortened as their axis turns towards or away from you (a short arrow means it runs mostly into or out of the screen), and an arrow grows gradually darker the more it points away from you. One that's nearly end-on fades out, as does one that would lie on top of another arrow from where you're looking, so two arrows never seem to point the same way; its value tag fades with it, and comes back while you drag it or type its value. All of this changes smoothly with the view and eases quickly in and out as you orbit, so nothing pops or flickers. Dragging still follows the arrow exactly.

### Fixed
- **The curved rotate arrow while orbiting** — it now glides round as the view turns instead of hopping a few degrees at a time, and blends smoothly into (and out of) its flat on-screen form when the turning plane is seen edge-on, rather than jumping between the two. Seen edge-on, it's dragged sideways along the curve as it's drawn (it used to need an up / down drag).

## v0.5.1 — 2026-11-03

### Added
- **Jump to the end of the timeline** — while the timeline is rolled back, a small marigold button at the timeline's right end (two arrows running into a bar) brings every step back in one tap.
- **Dots between timeline steps** — tap the dot between two steps to roll back to there, instead of aiming for the slider or the narrow gap.

### Changed
- **A clearer, more polished timeline** — it's labelled *Timeline* just above the steps (with how many there are, or "Rolled back · 2 of 4 steps"), sits on its own tinted strip, and its steps are cards (an icon tile and the step's name) joined by a line, so it no longer looks like the action bar that pops up over the view. Steps past the slider are dashed outlines, steps with a problem are tinted red or amber, the step being edited has a marigold ring, and the slider is a marigold handle on a bar. Rolled back, the timeline scrolls to keep the slider in view.
- **Timeline status tag** — the step count ("4 steps") and "Rolled back · 2 of 4 steps" are a small tag in the timeline's own colours: a pale marigold tag in light mode (solid marigold when rolled back), a dark marigold-tinted one in dark mode (solid marigold when rolled back).
- **Timeline icons in dark mode** — the step icons are a marigold tile with a dark icon, like the step buttons.
- **Undo and redo step through a rolled-back timeline** — while the timeline is rolled back, the undo and redo buttons turn into ◀ and ▶ arrows that move the slider one step left or right, in the same marigold as the jump-to-end button (Ctrl/⌘+Z and Ctrl/⌘+Y, and the ← → arrow keys, do the same). Back at the end of the timeline they're undo and redo again. Moving the slider is no longer an undo step of its own, so undo after coming back to the end undoes your last real change.
- **Undo works on a part you've just opened** — after reopening a part (or coming back to a page the browser had put to sleep), there's no history from before, so Undo used to be greyed out. Now Undo takes the last step off the timeline, one at a time, and Redo puts them back.

### Fixed
- **Fit and Home buttons at Compact size** — at the Compact size of buttons & text they slid up under the view cube; they now sit just below it, centred, at every size.

## v0.5.0 — 2026-11-03

### Added
- **Command search** — press `S` in the model (or Ctrl/⌘+K, or `/` anywhere), or tap the new magnifier at the top right, and type what you're after: every tool, view and setting is listed with where it lives in the menus and its shortcut. Matching is forgiving — words in any order, the start of any word, everyday words ("round" finds Fillet, "bevel" Chamfer, "stl" Export) — and Enter runs the top result. With nothing typed it lists everything, grouped like the menus. While sketching it offers the sketch tools first. On a phone the list is there to tap; tap the box to type.
- **See-through bodies and X-ray** — any body can be made see-through from its menu or the new button beside it in Bodies & Sketches, to see what's inside or behind it; `X` (or the X-ray switch in Bodies & Sketches) makes every body see-through at once. Taps go through a see-through body to what's inside, so you can pick a pin inside its housing.
- **Section caps per body** — in Section view the cut faces are now hatched in each body's own colour, with the hatching leaning the other way on neighbouring bodies, so it's clear which part each cut belongs to.
- **Size of buttons & text** — *Settings → Size of buttons & text*: Compact, Normal, Large or Extra large. Menus, panels, buttons and text all scale; the 3D view stays as it is.
- **Print-in-place gaps** — *Inspect → Print-in-place gaps* checks hinges, chains and anything printed already assembled: choose the smallest gap your printer manages (0.2–0.6 mm) and every pair of bodies closer than that is listed, with the faces that need opening up painted red (the bodies turn see-through so faces inside show) and the gap labelled. Tap one to look at it.
- **Text on curved faces** — tap a round face with Text (or pick a round face and choose Text) and the text wraps round it, engraved or embossed — on bottles, knobs, pots, and the inside of a bore. Its position is then *round* and *along* the face; the move arrows follow the curve.
- **Fillet or chamfer a whole face or body in one pick** — Fillet and Chamfer can now pick **Faces** (every edge round each face) or a **Whole body** (every edge), as well as single edges. Edges that can't take the size are skipped and the tool says how many. The body menu has **Round all edges** and **Bevel all edges**, and picking faces offers *Round edges* / *Bevel edges* in the action bar.
- **Heat-set inserts, nut traps and fits** — Hole has two new kinds: **Insert** (M2–M6 heat-set inserts: a flat-bottomed hole sized for standard CNC Kitchen / ruthex inserts, a millimetre deeper than the insert) and **Nut trap** (a hex pocket for an ISO nut over its bolt's clearance hole). A new **Fit** setting — press, snug, sliding or loose — adds the right room to a hole (and a nut pocket) for what goes in it.
- **Teardrop holes** — *Modify → Faces → Teardrop* (or *Teardrop* in the action bar for a round face) gives sideways holes a pointed 45° roof, or a flat-topped one, so they print without support inside.
- **Avoid supports** — *Inspect → Avoid supports* (also from Print check) lists every spot that would need support as the part sits, with a fix for each where there's a good one: sideways holes → teardrop; a ledge sticking out from a wall → filled underneath at 45°; the bottom outline → a 0.4 mm chamfer against the first layer's flare (elephant's foot). Long bridges, flat overhangs and curved undersides are explained, with a way to the orientation tools. Apply fixes one at a time or all at once; each becomes an ordinary step in the timeline, and a fix that doesn't work on the shape is taken back out with a note.

### Changed
- **`K` starts a sketch** — `S` now opens command search in the model (it used to start a sketch). In a sketch, `S` is still the select tool.
- **Smoother faceted surfaces** — the lines between small flat facets that meet at a shallow angle (wrapped text, faceted imports) are no longer drawn, so they read as one smooth surface.

### Fixed
- **Context menus at the edge of the screen** — a menu opened near the right edge could hang a few pixels off screen while it animated in.
- **Notes in Parameters** — a long note could be squashed and clipped by the fields after it.

## v0.4.1 — 2026-11-03

### Changed
- **Much faster real geometry** — threads, knurling, gears and other detailed parts are built for real and still come in quickly: a 30 mm M8 thread now takes under 1 s instead of about 11 s (desktop), a diamond knurl about 3 s instead of about 40 s, and parts with many faces (gears, knurls, imported parts) skip a slow face-and-edge lookup that used to dominate. Threaded bolts glue the thread in rather than fusing it over the core, big spline faces like a thread's flank are meshed directly, and knurls are built facet by facet without stitching.
- **Undo, redo and reopening are near instant** — results are kept in memory, so undo, redo or changing a value back doesn't rebuild anything, and slow results are kept on the device between sessions, so reopening a part with threads or knurls reads them back in a fraction of a second instead of building them again.
- **Quick-look threads are now an option** — *Settings → Threads & knurling in the view → Quick look* draws threads and knurls as lines on a plain surface for the very lightest view; it's off by default, and exports always get the real geometry.
- **Undo and redo moved to the bottom left of the view** — floating there like Bodies & Sketches at the top left, within easy reach of a thumb, and lifted clear of the sketch tools, the action bar and Parameters when they're along the bottom. The top bar has more room for the part's name and the tool's name and Confirm.

### Added
- **Delete a sketch from the model** — tap or click a sketch's shape (or, now, any of its lines and curves — handy for sketches without a closed shape, like a sweep path) and press Delete or Backspace to delete the whole sketch. If a later step is built from it, DadCAD says which and asks first, offering to hide it instead; Undo brings it back either way. Picking a line selects the whole sketch, lights its lines up, and offers Edit sketch, Hide and Delete in the action bar.
- **Sketch menu** — right-click a sketch's shape or line (long-press on a phone or tablet) for **Edit sketch**, **Extrude** / **Revolve** (that shape, or all of the sketch's shapes from a line), **Hide**, **Rename** and **Delete sketch**.

## v0.4.0 — 2026-11-02

### Added
- **Interactive tutorials** — a **Tutorial** button on the "What are we making?" page (and **File → Tutorials**) offers three guided walk-throughs, each making one real part from an empty start: **Basics** (a keyring tag: sketch, exact sizes, extrude, a hole, export — about 5 minutes), **Basics + intermediate** (a mounting plate: centred shapes, rounded corners, sketching on a face, a cut-through window, countersunk holes, then changing a size and watching the part update) and **Everything** (a desk organiser: a variable, a ready-made box, fillets, shell, engraved text, Print Check, a section view, then thickening every wall at once). A small card says what to do next; a pulsing ring points at the button or box to use, and numbered spots show where to tap on the model (turning the view to them if they're off screen or round the back). Each step checks the part itself rather than your clicks, so doing it a different way is fine, and Undo winds the tutorial back to match. If something goes a different way (the wrong plane, a size that's off, plain holes instead of countersunk) the card says how to put it right, and **Do it for me** does any step for you. Tuck the card away to a single line at any time; on a phone it shrinks by itself while a feature's panel is open. A tutorial starts its own new part (nothing of yours is touched), picks up where it was after a reload, and can be left at any time.
- **Sweep along a spline** — a spline (or a chain of lines, arcs and splines) works as a Sweep path, for smooth handles, cable routes and pipes traced from a photo.
- **Sweep along model edges** — Sweep's new **Path: Model edges** option sweeps a profile along edges picked on the part (a lip round a box's rim, a rail along an edge). **Place profile on the path** stands the profile's sketch at the start of the path, square to it, so you can draw it anywhere; **Turn** spins it in 90° steps.
- **Trim and offset splines** — Trim cuts a spline back to where lines, arcs or other splines cross it, exactly on the same curve (and the cut ends stay on the lines that cut them if you reshape the spline later). Offset makes a parallel copy of a spline, fitted to within a few hundredths of a millimetre; offsets that would fold back on themselves are refused with an explanation.
- **Shapr3D-style tool controls** — opening a tool or shape now turns the top bar into that tool's bar: a red **✕** (Cancel) where the logo was, the tool's name where the part's name was (hold it for a short description of what the tool does), a **Parameters** button (three sliders) and **Confirm** beside undo/redo. Sketching uses the same bar, with the sketch tool you're using as its name and **Finish** beside undo/redo. The old panel of options at the bottom is gone: sizes live on the model, picks live in a **Selections** button beside Bodies & Sketches (with a count, and a list to review, remove or clear what's picked), and everything else is in Parameters (a card on the right on a computer, a sheet from the bottom on a phone). What to do next, warnings and errors appear in a banner just under the top bar.
- **Move and rotate on the model** — anything placed in X, Y or Z (Move / Copy, ready-made shapes, gears, hinges, snap-fits, text, holes) gets a dot at its middle with short coloured X, Y and Z arrows round it, sized for a thumb. Drag an arrow to slide along it, or the dot to slide freely on the plane. Each arrow shows its value in a tag beside it. The small turn button swaps the arrows for one curved arrow lying in the plane the part turns in: drag along it and it follows your finger; the dot becomes a red ✕ that goes back to the arrows. In Move the arrows are always out; in every other tool only a small dot shows (it grows to show a move icon under the mouse), so the tool's own arrows have room and the part stays visible — tap the dot to bring the move arrows out (the tool's arrows step aside meanwhile); the dot turns into a red ✕, and tapping it puts them away. Value tags never cover the dot.
- **A number keypad for every value** — tapping any value on the model, a sketch shape's size or dimension, a box in Parameters or a variable opens DadCAD's own keypad (docked along the bottom on a phone, beside what you tapped on a computer) instead of the phone's keyboard: digits, + − × ÷ and brackets for sums, unit keys (mm, cm, in, deg) and your variables as keys. The first key replaces the value, ✓ applies it, ✕ puts it back, and the ⌨ key swaps to the device keyboard if you want it. Changes preview as you key them in. With a real keyboard you can just type.
- **Value tags on the model** — every arrow on the model shows its value in a tag; tap the tag to key in an exact number. Tags that would overlap are moved apart, and tags near the edge stay on screen.
- **Sketches follow their face** — a sketch drawn on a face of the part moves with that face when an earlier step changes (make the box taller and a sketch on its top rises with it, along with everything built from it). If the face disappears altogether, the sketch stays where it was and says so.

### Changed
- **The keyboard never pops up by itself on phones and tablets** — the app no longer puts the cursor in a text box on its own anywhere on a phone or tablet, and numbers now go in with DadCAD's own keypad, so the phone's keyboard only appears for words (a name, some text) when you tap the box. Phones and tablets are recognised more reliably too (including with a stylus, or when asking for the desktop site). On a computer nothing changes: the box is focused so you can just type.
- **More room while you type on a phone** — while the on-screen keyboard is up, the app fits itself to the space above it and puts away the bottom bar, the timeline, the sketch tool row, the action bar and the view buttons; they come back as soon as the keyboard goes.
- **Tutorials use the new controls** — the guided walk-throughs now point at the value tags on the model, the keypad, Parameters and Confirm, and say "key in" on a phone and "type" on a computer.
- **Friendlier sketch prompts** — sketch fillet, offset and pattern, and a photo's scale, ask you to enter the value and tap ✓ rather than to press Enter.
- **Finishing a sketch frames it** — back in 3D, the view now fits the part and the new sketch, so a sketch bigger than the starting view no longer runs off screen.
- **Text and shapes start where you tapped** — opening Text or *Add shape* from a tapped face puts it at the tapped spot, rather than at the face's projection of the origin.
- **No red warning before you've picked anything** — a new Fillet, Shell, Hole and the like no longer shows "Select at least one edge" (or similar) in red before you've had a chance to pick; the banner says what to tap instead.

### Fixed
- **The page no longer zooms** — pinching with two fingers (or a trackpad), double-tapping, Ctrl/⌘ + the mouse wheel over the menus and panels, and Ctrl/⌘ with + − 0 all used to zoom the whole page, buttons and all. Only the 3D view zooms now.
- **Arrows and tags trailing the view** — the arrows, value tags and labels on the model were drawn with the camera as it was one frame earlier, so they lagged while turning the view and were left out of place when it stopped (worst with the curved rotate arrow).
- **Dragging arrows on a phone** — a finger dragging a move or rotate arrow could be taken over by the browser part-way, snapping the value back.
- **Moving between size boxes no longer loses the one you tapped** — finishing one value (say Width) and tapping the next (Depth) redrew the whole panel, throwing away the box you'd just tapped; on a phone the keyboard closed again straight away. The panel now only redraws when a value changes what it shows, and keeps your place in the box you're typing in when it does.
- **Hole preview error** — opening Hole showed "Cannot read properties of null" until a face was tapped; Thread and Knurl did the same, and now say what to tap instead.
- **Revolve across its axis** — a shape lying across the axis now says so ("The shape crosses the axis…") instead of a general geometry error.
- **Variables window** — pressing Enter after renaming a variable could throw an error as the window redrew; it now updates in place.

## v0.3.4 — 2026-11-01

### Added
- **Split Face** (Modify → Faces) — divide faces along the lines of a sketch. Draw the dividing lines in a sketch on (or facing) the part, pick the faces, and they're split where the lines cross them, pushed straight through along the way the sketch faces. The part stays one piece, but each area is now its own face you can pick, push/pull or draft on its own. Splits stay put through later steps (fillets, moves, joins…).

### Changed
- **Modify menu, rebuilt for touch** — three categories like Create: **Edges** (Fillet, Chamfer), **Faces** (Push/Pull, Shell, Draft, Knurl, Split Face) and **Bodies** (Move / Copy, Pattern, Mirror, Combine, Split Body, Delete Body). Same behaviour as Create: lists fly out on hover on desktop, open in place on a phone.
- **Split is now Split Body**, with a cleaner icon (a body in two halves either side of a dashed cut).
- **Parameters are now Variables, in Settings** — out of the Modify menu and into Settings → *This part's variables* (still in Bodies & Sketches too), with a plainer explanation: a variable is a size with a name; type its name into any size box instead of a number, and that size follows it.
- **File and Inspect menus match Create** — the same large, touch-friendly style: tall rows with bigger icons on desktop, and one row of large tiles on a phone.

## v0.3.3 — 2026-11-01

### Added
- **Click between timeline steps to jump there** — clicking (or tapping) the timeline in a gap between two steps moves the end-of-timeline slider straight to that gap, the same as dragging it there; clicking past the last step brings everything back. Steps sit a little further apart so the gaps are easy to hit, and it can be undone like any other step back.
- **The view frames the model whenever the timeline slider moves** — dragging it, clicking a gap, using the arrow keys on it or *Roll back to here* all fit the view to the part as it stands at that point (the origin planes when nothing's left).

### Fixed
- **Drag arrows pointing the wrong way mid-drag** — dragging an arrow through zero (a push/pull from out to in, an extrude to the other side) turned it red straight away but left it pointing the wrong way until you let go. It now stays on the right side and points the right way while you're still holding it.

### Changed
- **Smooth round surfaces, no seam lines** — cylinders, spheres, cones, tori, holes and extruded circles no longer show a line down the side (or at a sphere's poles) where the geometry wraps round to meet itself. Surfaces the kernel had built in pieces (an extruded circle came out as two half-cylinders) are joined into one face, so it highlights and picks as a whole; perfectly smooth joins (like between the spans of an extruded spline) are hidden too. Lines where a rounded face meets a flat one — the edges of a fillet — stay, since they're real boundaries.
- **Create menu: snappier category lists on desktop** — moving between categories now switches the list (and its highlight) instantly; the brief hold only applies while the mouse is actually moving right towards the list that's open, and ends the moment it pauses. Lists are placed beside the menu by trying, in order: top level with the top of the menu; bottom level with the bottom of the menu; top level with the category's own row — taking the first that sits right next to that category and fits above the timeline. Any future rail menu with categories uses the same rules.
- **Drag arrows stand straight out of their face, in true perspective** — each arrow is a flat shape standing perpendicular to the face it sizes, turned about its own axis to face you. It shortens naturally as you come round to look down it, until, seen from its tip, it's just a thin line (its width, edge-on), which you can still grab and drag. The round dot now appears only when an arrow points straight away from you (seen from behind).
- **Drag arrows are never inside the part** — every arrow now stands in the open with the same gap and shadow, whatever it sizes. Where its size grows *into* the material (fillets, chamfers, cut pockets, hole depths, a tube's or hole's inside diameter, a pushed-in face) the arrow stands outside that surface and points in at it — blue for positive values, red for negative. Arrows that would start buried in the part (Move, Pattern) slide out along their direction to its surface. In a narrow space, such as a small bore, an arrow shrinks to fit instead of running into the far wall. Move's arrows are now plain blue like the rest, so red always means a negative value.
- **Negative values show as red arrows pointing in** — when a drag arrow's value goes below zero (a reversed extrude, a negative offset), the arrow turns red and turns round: it stays in the same place standing off its face, but points in at it.
- **Drag-arrow shadows come from the camera** — cast by a light just above your point of view (like a flash on top of a camera), so each shadow falls just below its arrow from wherever you look, instead of always down and to the right.
- **Shadows are lighter and fade gently** — strongest at an easy three-quarter view of a face, fading slowly to nothing both as the face turns edge-on and as you come round to looking straight down at it (and as an arrow tilts into its face). Changes ease in over a moment instead of snapping.
- **Fixed: shadows spinning or flipping when looking almost straight down at a face.** The shadow's outline is now worked out from a steady direction there, so it holds still as you orbit.
- **Shadows stay on the part** — each one is cut to the outline of the face it falls on, so it never spills past the part's edge onto the grid.

## v0.3.2 — 2026-11-01

### Changed
- **Drag arrows sit in the scene better:**
  - a little air between each arrow and the surface it used to touch;
  - a soft shadow on the face under the arrow — the arrow's true outline as a light from the upper left of your view would cast it on that face, so it changes shape as you orbit. It shows only when that face is in plain view and lit from that side, and fades out where it would run off the face or behind something;
  - an arrow fades gradually as the model hides more of it, but never vanishes entirely (arrows swapped for the one on the other side as you orbit still swap as before).
- **Create menu, rebuilt for touch** — five big categories instead of one long list: **Import** (From a file, Templates), **From Sketch** (Extrude, Revolve, Sweep, Loft), **Shapes**, **Features** (Hole, Thread, Text) and **Generators** (Gear, Hinge, Snap-fit). On desktop, hovering a category (or clicking it) opens its list beside the menu, like a desktop OS menu: the list lines up with the top of the menu (moving up only as far as it must to clear the timeline), you can cut diagonally across other categories to reach it, and moving the mouse away closes the list but leaves the menu open. On a phone the five sit in one row of large tiles; tap one to open its list, and the back arrow returns to the categories.
- **"Make a…" is now "Templates"** — on the "What are we making?" page, in the Create menu and in its window title.
- The "What are we making?" page now reads **Make Sketch**, **Open File** and **Templates**.
- **Leaving a sketch from the rail** — while sketching, File, Create, Modify and Inspect are no longer greyed out: tapping one cancels the sketch and opens that menu. If anything was drawn or changed, it asks first (Keep sketching / Discard). Settings still opens over the sketch without leaving it. While you're still choosing a plane to sketch on, tapping another rail button simply stops choosing.
- **Print Check** is now spelled with a capital C in the Inspect menu and its panel.
- The **Thread** icon is now a short piece of threaded rod (round end, notched sides, helical crests) instead of a ladder.
- **Origin planes are 25 mm square** — each one now covers exactly one 5 × 5 block of the floor grid (5 mm squares, a heavier line every 25 mm). The Home view centres on and frames the smaller planes, so the planes sit balanced in the middle of the screen with the grid filling the view around them.
- The floor grid has one more column of 25 mm blocks along its far edge (the one across the top right of the screen in the Home view), so its corner no longer shows in the middle of the view.
- The **Gear** icon (Create menu) is now a proper symmetric 10-tooth spur gear instead of a lopsided outline.
- The **Prism** icon is now a six-sided (hexagonal) prism, matching the shape it makes by default, instead of looking like the Box icon.

## v0.3.1 — 2026-11-01

### Added
- **Pick sketch shapes right in the model** — finished sketches now show a light fill on every closed area. Hover one and it lights up; click (or tap) it to select it. Shapes inside or overlapping each other split into separate pieces you can pick on their own — a circle inside a square gives you the ring and the circle; two overlapping shapes give you each part and the overlap. Shift-click (or just keep tapping on a touch screen) to pick several. The bar at the bottom then offers **Extrude**, **Revolve** and **Edit sketch**, and Extrude/Revolve start with exactly the shapes you picked (also when started from the Create menu).
- **Cancel a sketch** — while sketching, a **Cancel** button sits beside **Finish** in the top bar (same size and shape). It throws away everything done since the sketch was opened and leaves sketch mode: a new sketch is removed completely, an existing one goes back to how it was, and those steps drop out of undo/redo. It asks first if anything was drawn or changed.

### Changed
- The sketch top bar's **Finish sketch** button now just says **Finish**, and Cancel, Finish, undo and redo share one 44 px height with tidier spacing. Settings stays on the rail while sketching (on desktop).

### Fixed
- **Finishing a sketch could lose the last shape.** A rectangle (or circle, slot, polygon…) still waiting for its typed size was thrown away when you pressed **Finish**, so the sketch looked empty afterwards. Finish now keeps it at the size shown, along with a spline or line chain you were in the middle of. If a typed size can't be read, the sketch stays open so you can fix it.
- A brand-new sketch finished with nothing in it is now removed again (as Esc already did) instead of leaving an empty step in the timeline.

## v0.3.0 — 2026-11-01

### Added
- **Trace a photo in a sketch** — the new **Photo** tool in the sketch toolbar brings in a picture (on a phone you can take one right there) and lays it under the sketch, so you can trace a broken part, a drawing or a template. Then give it its real size one of two ways:
  - **Scale with 2 points** — tap both ends of something you know the length of (a ruler is ideal), type the real length, done. *Straighten too* also turns the photo so that line runs level (or plumb).
  - **Straighten (paper)** — lay the part on a sheet of Letter or A4 paper (or next to a credit card), tap the four corners in any order and confirm the size. DadCAD removes the camera's perspective and sets the scale in one step, so a photo taken at an angle traces true. (In testing, a 50 mm disc photographed at a steep angle measured 49.7 × 50.0 mm after straightening.)
  - A **magnifier** follows your finger (or mouse) while you place or drag a point, and every point can be dragged to fine-tune before you confirm.
  - Move the photo by dragging it, turn it with the round handle (it clicks square), resize from the corner, set its **opacity**, turn it 90°, flip it, hide it, replace it or remove it. **Done** goes back to drawing.
  - Photos are saved with the part (shrunk to at most 2400 px), stay out of the undo history so undo stays fast, never slow down model rebuilds, and are tidied away when nothing uses them any more.
- **Splines** — the **Spline** tool (N) draws a smooth curve through the points you tap. Tap the first point to close it into a loop, tap the last point again (or **Finish**) to end it, **Undo point** to step back. Drag its points to reshape it; its points snap and take constraints like any others. Splines make real smooth surfaces when extruded or revolved, cut and split other shapes into separate profiles, and can be mirrored and patterned.
- **Projected edges stay linked to the model** — project a model edge or face into a sketch and it now follows when the model changes (a box gets wider, a hole moves), and everything you've constrained to it follows too, all the way through to the features built on that sketch.
  - If its source goes away or changes into a different kind of shape (deleted, suppressed, a box turned into a cylinder), DadCAD doesn't guess: the projection keeps its last position, turns dashed red, the sketch is flagged in the timeline, and it reconnects by itself if the source comes back.
  - Select a projection and tap **Unlink** to freeze it where it is.
  - Only geometry that exists before the sketch can be projected (anything later would depend on the sketch itself), and DadCAD now double-checks the edge you tapped so it can never link the wrong one.
  - Linked edges can't be trimmed (unlink first); mirrored and patterned copies aren't linked.
  - If a shape you picked for an extrude moves so the spot you tapped ends up just outside it, the nearest shape is used instead of losing the profile.
- **"Make a…" starter parts** — pick a ready-made part and change a few sizes; everything else follows. Box with lid, project enclosure (screw posts and a screw-down lid), spacer / standoff, L-bracket (with gusset and screw holes), wall hook (countersunk screws), fluted knob for a D-shaft, and cable clip. A panel opens with the part's sizes for live changes; they're ordinary parameters, so they're also in Modify → Parameters later. Every part is built to rebuild for any sensible sizes, in millimetres or inches. Find it on the empty part screen and at the top of the Create menu.
- **Roadmap document** — [ROADMAP.md](ROADMAP.md) tracks what's next, ideas, what's been deferred (and why), and what has shipped.

### Changed
- **New empty-part screen** — *Start a sketch*, *Open a part* and the new *Make a…*. (*Drop in a box* is still in Create.)
- **Boxes can have rounded corners** — a *Corner radius* size on the Box shape.
- **Sketch toolbar** — a little narrower per tool on desktop so more fits, scrolls sideways with the mouse wheel, and no longer jumps back to the start when you pick a tool near the end.

## v0.2.3 — 2026-11-01

### Added
- **Drag the end of the timeline to step back and forward** — grab the marigold marker at the end of the timeline and slide it left: each step you pass greys out and drops out of the model in the 3D view, live. Slide it right to bring them straight back — nothing is lost until you change something. Tap the marker to jump back to the end; with a keyboard, focus it and use ← →. Works with a finger or a mouse, scrolls the timeline when you reach its edge, and each drag is one undo step.

### Changed
- **Bodies & Sketches moved into the 3D view** — its button now sits at the top left of the view, styled like Fit All and Home, and the panel slides out from the left on every screen size. Same behaviour as before.
- **Cleaner top bar** — the storage badge (saved to server / on this device) now sits inside the end of the part name box, and undo / redo moved to the far right. The part name box rests a shade lighter than the bar and brightens when you hover or edit it.
- **A tidier left rail on desktop** — the long, scrolling list of tools is now six equal buttons that fill the rail's full height on any screen (no scrolling) and leave the 3D view more room: **File, Sketch, Create, Modify, Inspect, Settings**. File, Create, Modify and Inspect open their tools in a menu beside the rail, lined up with the top of the button (or, when it's too tall for that, as low as it fits without covering the history bar), grouped with headings, keyboard shortcuts shown and two columns for the long lists; picking a tool, tapping anywhere else or pressing Esc puts it away, like Bodies & Sketches. **Sketch** starts a new sketch in one click (no menu); while you're sketching it turns into **Finish**. **Settings** opens the settings straight away. Create now lists Sweep and Loft next to Extrude and Revolve.
- **Same order on phones** — the bottom bar now reads File, Sketch, Create, Modify, Inspect, Settings too. While sketching on a phone, Settings sits in the top bar (the bottom bar is hidden), and Finish sketch is shortened to Finish to make room.
- **Snapping moved to Settings, and now works everywhere** — the Snap and Snap to… buttons are gone from the sketch toolbar; all snapping options live in Settings → Snapping and apply across the app: sketch drawing (as before), the drag arrows on the model (grid step for sizes, a new **angle step** of 1°, 5°, 15° or 45° for turning handles; off = exact values), and tapping a face to place holes, text, shapes, gears, hinges and snap-fits (rounded to the grid). The settings dialog no longer jumps back to the top when you flip a switch.
- **New settings icon** — a proper cog instead of the old sunburst.
- **Cancel puts the view back too** — cancelling a create or modify panel (Cancel, Esc or Back) now fits everything into view once the part is back to its old size, so a preview that grew the part (and zoomed out to follow it) no longer leaves it small and off-centre.

## v0.2.2 — 2026-10-31

### Added
- **Drag arrows on the model** — while a create or modify panel is open, blue arrows sit on the part where its sizes are: pull one to change that size live (the arrow rides along with the surface, and a bubble shows the value), and when you let go the matching box in the panel is selected so you can type an exact number. Tapping an arrow without dragging just jumps to its box. They snap to tidy steps that get finer as you zoom in (hold Shift for ten times finer), never orbit the camera, and work with a finger or a mouse.
  - **Extrude** at the end cap, pointing the way it extrudes (into the hole for a cut); both ends for symmetric and two-sided extrudes. **Revolve** swings round its axis.
  - **Shapes** get one arrow per size on the faces turned towards you — width, depth and height on a box; diameter and height on cylinders, prisms and cones (plus top Ø), tubes (plus inner Ø), spheres and tori. Pulling a face whose opposite side would otherwise move shifts the shape's offset so the far face stays put.
  - **Fillet** and **chamfer** point in from where the corner was, along the corner's bisector, sitting on the new rounded or bevelled surface. **Push/Pull** on the moved face, **shell** on the rim of the opening, **hole** diameter, depth and counterbore/countersink sizes, **thread** and **knurl** length, start and depth.
  - **Move** gets X/Y/Z arrows and a turning handle, **pattern** spacing arrows on the last copy, **mirror** and **split** the plane's offset, **text** letter height and depth, and the **gear**, **hinge** and **snap-fit** generators their main sizes.
  - Drawn on top of everything, sized the same on screen at any zoom, and still there when a value is too big for the kernel so you can drag back.

### Changed
- **The camera keeps what you're editing in view** — while a create or modify panel is open, the view frames the body the feature makes or reshapes as soon as its preview appears, and reframes it whenever it changes size or moves (a longer extrude, a taller box, a wider pattern). Changes that leave its size alone, like a fillet radius, don't move the camera, and your viewing angle is always kept. The framing accounts for the panel, so nothing hides behind it on desktop or mobile.
- **Isometric Home view** — new parts, the Home button and the 0 key now show a true isometric view (equal angles to X, Y and Z), framing the origin planes in an empty part. The three origin planes are equal squares fixed in the positive corner; from Home the XY floor is half clear (about a fifth before), the front XZ wall fully tappable and the YZ wall half. Where translucent planes overlap on screen, the one facing you more squarely wins as before, but when they face you about equally the nearest one does — so no plane is ever left untappable from Home. Project thumbnails use the same view.
- **Bodies & Sketches puts itself away** — choosing anything from a body's menu, opening a sketch, renaming or opening Parameters closes the panel, and so does tapping anywhere outside it (the tap still does its job). The eye buttons, colours and components stay put so you can tweak several in a row.
- **Zebra stripes where bodies overlap** — faces that bodies share are drawn in interleaved diagonal stripes of their colours, so you can see exactly where one part ends and the other begins. Three, four or more bodies sharing a face each get their own stripe in the cycle; separate groups of overlapping parts are striped independently. Stripes stay about the same width at any zoom, don't swim while you orbit, keep edge lines solid, and step aside for the print check's overhang shading.

## v0.2.1 — 2026-10-31

### Fixed
- **Text tool rebuilt** — engraving used to wipe out most of the body, many letters (B, P, R, e, g, 3, 6, 9, &, …) came out as broken geometry that could make emboss replace the whole part, and some characters (like Ø) crashed the geometry engine. Text is now built straight from the font outlines: Roboto's overlapping outlines are merged with the nonzero fill rule (Clipper), each letter becomes a clean face and prism, and all letters go into one boolean with the part. Every glyph in the font validates, engrave and emboss remove/add exactly the same volume, and typical labels build in well under a second.

### Changed
- **Text options** — *Letter height* is now the height of a capital letter and the text is centred on its position (older parts keep their original size and placement). Multi-line text (Shift+Enter on a keyboard, Return on a phone), extra letter spacing, engrave is the default on a face, printability tips, and a warning naming any characters the font doesn't have.

## v0.2.0 — 2026-10-31

### Added
- **Sketch editing tools** — *Fillet* (tap a corner, type the radius), *Offset* (whole connected outline, flip side), *Mirror* (tied with symmetry constraints), *Pattern* (row or circle, tap to place the centre) and *Project* (model edges or a face's whole outline as fixed purple reference geometry). Live previews, typed values, Esc steps back, Enter applies. Selections in Select mode offer *Mirror…* and *Pattern…* directly.
- **Push/Pull** — move flat faces in or out (also from the action bar when you tap a face).
- **Draft** — tilt walls a few degrees about a base or top neutral plane.
- **Sweep** — run a closed profile (holes included) along a path drawn in its own sketch, optionally twisting with it.
- **Loft** — blend between one-shape sketches in timeline order, smooth or ruled.
- **Print check** (Inspect → Print check, `P`) — overhang shading with an adjustable angle, bed-contact faces, overhang/contact area, height and footprint, brim hint, best-orientation suggestions and *Lay flat on a face*. Orientation is a *Print orientation* timeline step that sets parts exactly on Z = 0.
- **Knurl** — diamond (exact pyramid lattice) or straight knurls on the outside of round faces.
- **Gear** — involute spur, helical and herringbone gears with bore and print backlash; the panel shows pitch/outside diameter and the meshing rule.
- **Hinge** — print-in-place hinge: two leaves on a captive pin with clearance all round and optional countersunk screw holes.
- **Snap-fit** — cantilever hook with root fillets, permanent or removable catch, and a bend-strain check against the part's material.
- **Share links** — File → Share link makes a view-only link (orbit, measure, section, print check, download, copy to your own parts) that always shows the latest saved version; Stop sharing turns it off.
- **Part thumbnails** — clean ¾-view shots in the parts grid, refreshed as you work; exported 3MF files include the thumbnail.
- **3MF import**, and *Open STL / 3MF / STEP…* in the parts grid opens files as new parts.

### Fixed
- **Overlapping bodies no longer flicker** — coincident faces of overlapping bodies used to z-fight into a hatched pattern; they now render cleanly, with both bodies' edges still drawn.
- **STL import works** — it failed on this OpenCascade build; STLs are now sewn into solids with coplanar facets merged.
- **Face normals** were flipped for some faces (affected measuring angles between faces).
- **Server** — two saves of the same part at the same moment could fail with a temp-file clash.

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
