<p align="center"><img src="assets/icon.png" width="112" alt="DadCAD icon"></p>

<h1 align="center">DadCAD</h1>

<p align="center"><b>Dads, moms, kids, anyone can easily take an idea from thought to a physical 3D print in record time.
<br><br>
Toddler in your arms? No problem, DadCAD works on your phone. Phones dead? Any laptop, desktop, tablet, or smart toaster with a web browser can run it anywhere you're at.</b><br><br>
Self-hosted · Caches for full offline use · Phone, tablet and desktop · So easy, even your dad could use it</p>

<p align="center">
  <img src="docs/screenshots/hero-desktop.png" width="100%" alt="DadCAD on desktop: a Raspberry Pi case with screw posts, USB-C, HDMI and LED openings, and a vented lid with countersunk screw holes and an engraved label, with its 18-step timeline along the bottom">
</p>
<p align="center">
  <img src="docs/screenshots/phone-model.png" width="24%" alt="On a phone: tap the Pi case's front wall and the action bar offers Sketch, Push/Pull and More, with the case's width, depth and height to change underneath">
  <img src="docs/screenshots/phone-sketch.png" width="24%" alt="On a phone: sketching an Ethernet port on the case's front wall, its width and height ready to type at the top">
  <img src="docs/screenshots/phone-extrude.png" width="24%" alt="On a phone: the port extruded as a cut through the wall, with its depth on a tag by the drag arrow">
  <img src="docs/screenshots/phone-dark.png" width="24%" alt="On a phone in dark mode: the Pi case and its lid">
</p>

---

## Why DadCAD

Free time shrinks fast once kids show up. The part you need is usually simple — a spacer, a hook, a knob, a battery-door replacement — but firing up a full desktop CAD suite, waiting for it to sign in, update and load means it doesn't get done.

DadCAD is the opposite:

- **Grab whatever device is closest.** Phone, tablet, laptop, desktop — same app, same projects. There are [apps for iPhone, iPad and Android](docs/apps.md) that need no server, or just open the URL.
- **Fast to a printable part.** Tap two corners, type `40` ↹ `20` ↵, tap **Extrude**, export 3MF. That's a part. Or start from a template — a box with lid, an enclosure, a bracket, a wall hook, a knob — and just change its sizes.
- **Grab it and pull.** Every size has an arrow on the model while you edit — drag it to resize live, or tap its value to type an exact number.
- **Actually parametric.** Sketch constraints, dimensions, a feature timeline you can edit and roll back, and named variables (`wall = 2.4`, then type `wall*2` into any size).
- **Made for printing.** Fillets, chamfers, shells, holes for heat-set inserts and nut traps, real threads with print clearance, gears, print-in-place hinges, snap-fits — and a print check that shows overhangs, fixes them and picks the best way up.
- **Yours.** One Docker container on your own server. Projects live as plain JSON files in a folder you control. No account, no subscription, no telemetry.
- **Works offline.** After the first visit everything — including the 7 MB geometry kernel — is cached on the device. Model on a plane, in the garage with no Wi-Fi, or at the in-laws'. Changes sync back to your server when it's reachable again.

What it deliberately leaves out: rendering, simulation/stress analysis, CAM, sheet metal, drawings, cloud collaboration. If you need those, you need Fusion. If you need a quick 3D model in less time than it takes Fusion to boot to a blank document, you need DadCAD.

---

## Features

[On your phone](#on-your-phone-and-everything-else) · [Start in seconds](#start-in-seconds) · [Sketch](#sketch) · [Model](#model) · [Parametric](#change-anything-later) · [Print](#ready-for-the-printer) · [Threads & mechanisms](#threads-gears-hinges-and-more) · [Inspect](#inspect) · [Import meshes](#meshes-become-editable-parts) · [OpenSCAD](#openscad-files-become-real-solids) · [Bodies](#bodies-and-simple-assemblies) · [Files & sharing](#files-saving-and-sharing)

### On your phone (and everything else)

<p align="center">
  <img src="docs/screenshots/phone-keypad.png" width="24%" alt="DadCAD's own keypad on a phone: typing the cut's depth, with units, sums and the part's variables as keys">
  <img src="docs/screenshots/phone-move.png" width="24%" alt="Move on a phone: a dot at the bracket's middle with X, Y and Z arrows, each with its value in a tag; the dot turns it">
  <img src="docs/screenshots/phone-sketch-fillet.png" width="24%" alt="Rounding a sketch corner on a phone: tap the corner, the radius is ready to type, a ball on the rounding drags it bigger or smaller">
  <img src="docs/screenshots/phone-knurl.png" width="24%" alt="Knurling a thumb wheel on a phone: a band round the wheel drawn with the diamond pattern, a grip at each end and a tooth for the depth; in Parameters, a picture of the knurl with its pitch, groove angle and depth">
</p>
<p align="center">
  <img src="docs/screenshots/phone-sideways-tool.png" width="49%" alt="A phone on its side: rounding a bracket's corners, with Parameters standing beside the part">
  <img src="docs/screenshots/phone-sideways-sketch.png" width="49%" alt="Sketching with the phone on its side: Constrain, Dimension, Draw, Modify and More down the left, and the Draw menu open beside them">
</p>

- **Touch-first, mouse-perfect.** One finger orbits (or draws in a sketch), two fingers pan and pinch-zoom, long-press for a menu. On desktop: left-drag orbit, right/middle-drag pan, wheel zoom to cursor, full keyboard shortcuts (press `?` or F1 for the list; Ctrl/⌘+E exports, Ctrl/⌘+O opens a file).
- **Either way up.** Turn the phone on its side and the tools stand down the left, with a tool's sizes beside the part instead of over it. In the middle of a sketch too: they move, and what you've drawn stays.
- **An action bar that knows what you tapped.** A flat face → *Sketch / Push/Pull / Hole / Text / Add shape*; a round face → *Thread / Knurl / Text / Teardrop*; edges → *Fillet / Chamfer*; faces → *Shell / Draft / Round edges / Bevel edges*. The likeliest action comes first, the rest under *More*, and the sizes of the step that made what you tapped are right there to change (on a phone, on a row of their own).
- **The view follows your work — and only when it has to.** Open a tool and the view frames exactly what it's working on (the edge you're rounding, the face you're pushing, the sketch you're extruding, with room for the arrows), turning to a comfortable three-quarter angle only if it's hidden, edge-on or, for depth, dead on. Already well placed? Nothing moves. As you drag or type sizes it keeps the work in sight both ways — backing off as it grows, coming back in as it shrinks — and when you confirm it stays on what you just made rather than jumping out to everything. Open a panel or the keypad and the part makes room (backing off only if it would otherwise be covered), then comes back as it closes. Move the view yourself and it backs off; Cancel puts it back. Sketches open square-on, centred on your work (zoomed in on a big face, it keeps your zoom where you tapped), and finishing returns to where you were. Orbit turns round the middle of the object you grab (or, zoomed in, the feature you grab — a hole, a boss, a face), with a small marker at the turning point — like a turntable, so the part stays the right way up from any view, the Top view included, and a fast drag stops straight overhead instead of flipping over. Zoom goes to the point under the pointer, a slide keeps what you grabbed under it, and a pinch keeps hold of what's between your fingers. Prefer a fixed turntable? *Settings → Orbit* switches from *Object Oriented* to *Classic*, which always turns round the middle of the view. The Fit button frames what you're working on; tap again for everything.
- **Your printer's bed, in the view.** The floor grid is the bed you set in Settings, centred on the origin. The button under Home shows the printer's whole build volume as a lightly shaded box, so you can see whether a part fits before you export it.
- **Sizes live on the model, shaped like what they change.** Drag one, or tap its tag to key in a number. A push (an extrusion, a box's face, a depth) is an arrow; a diameter is a **ring** on the round edge itself, with a grip that sits where the ring reads best; a knurl or thread is a **band** round the shaft, drawn with its pattern — drag either end (with a mouse, the band itself to slide it), and the tooth for a knurl's depth; a fillet or chamfer is the **rounding drawn across the corner** with a ball to pull in or out (sketch corners too); a count (a pattern's copies, a gear's teeth, a hinge's knuckles, crush ribs, a prism's sides) is a **− n +** chip; a pattern's spacing is a grip on its last copy, on a line ticked at every copy; a plane (Mirror, Split, an offset plane, the Section view) has a **tab** on its edge; Shell's wall is a **caliper** across it; a turn (Revolve, Draft, Teardrop, a circular pattern) is an **arc** you drag round; text size and Scale have a **corner grip**. Position and rotation use one dot with X, Y and Z arrows; tap the dot to turn instead.
- **Dragging keeps up, even on big parts.** While you drag a size, cuts, joins, holes, patterns, Combine and text follow your finger using the part as it's already drawn — 17 ms a step for a hole in a knob with a real diamond knurl, which takes 1.4 s to build exactly — and the exact part is built the moment you let go.
- **Controls that never sit on each other.** Every arrow, tag and move dot has a finger-sized target, and in every tool they're laid out together: when one would land on another — two arrows on a small hole, an arrow under the move dot, a tag over an arrow, anything under the view cube, undo or Parameters — it slides out along its own line (or steps aside), with a dashed line back to where it acts. Dragging still follows your finger exactly. Tools with many sizes keep the main one or two on the model and draw the rest as a picture in Parameters.
- **Pictures of the sizes nobody drags.** Hole, Knurl, Thread, Gear, Hinge and Snap-fit draw what they make in Parameters — a hole in section, the knurl's pattern with a close-up of its teeth, a few turns of the thread with its nut or screw, gear teeth meshing with a rack, a cut through a hinge's knuckle, a snap hook side-on — each size in a box by its dimension line. Tap the box or the line to type it.
- **Back does what you'd expect.** On a phone, the Back gesture (or the browser's Back button) closes the keypad, the command search, a menu, a dialog or a tool's Parameters (the tool and its picks stay), then puts the tool down, and asks before leaving a sketch with changes — it only leaves DadCAD when there's nothing left to close.
- **The screen stays on while you work:** while the keypad is open (you're likely measuring the real thing), during an import, and while a long build runs.
- **DadCAD's own keypad** for every number: units (`3/8in`), sums (`40/2`), brackets and your variables are keys, instead of hunting through the phone's keyboard. *Next* (above ✓) steps to the next size, and the view keeps what you're sizing in sight above the keypad. With a real keyboard, just type.
- **Command search:** press `S` (or Ctrl/⌘+K, or `/`), or tap the magnifier, and type what you want — "fillet", "round", "bevel", "stl", "x-ray". Every tool, view and setting, with its menu path and shortcut.
- **Easy to read.** Geist type with Geist Mono for every number, big tap targets, light and dark themes that follow your device, and four sizes for buttons and text.
- **Icons you can read at a glance:** shaded, ink-outlined drawings — a block with its edge rounded for Fillet, a slab pulled up for Extrude, a bored block for Hole, flat front-on drawings for sketch tools and constraints — so you see what each does before you read its name.
- **Settings in tabs:** Printer, Display, Snapping, This part and About. Pick your printer from the list (Bambu Lab, Prusa, Creality, Elegoo…) and the bed size is set for the export check, Fit to bed and the floor grid — or choose **Custom** and type in any bed's width, depth and height.
- **Menus where you'd look:** long-press (or right-click) a body for *Move / Copy, Pattern, Mirror, Hide, See-through, Round or Bevel all edges, Rename, Size & weight, Delete*; a sketch for *Edit, Extrude, Revolve, Hide, Rename, Delete*; a timeline step to edit, rename, suppress, delete or roll back to it.

### Start in seconds

<p align="center">
  <img src="docs/screenshots/desk-templates.png" width="74%" alt="Templates: box with lid, project enclosure, spacer, L-bracket, wall hook, knob and cable clip">
</p>

- **Templates:** a box with a press-on lid, a project enclosure with screw posts and a screw-down lid, a spacer, an L-bracket, a wall hook, a knob for a D-shaft and a cable clip. Pick one, change a few sizes in its panel, and everything else follows — they're ordinary steps you can keep editing.
- **Trace a photo** and **Import a file** sit right on the start screen: one tap opens the photo tool on a new sketch, or brings in an STL, 3MF, STEP or SCAD.
- **Guided tutorials** for people who've never used CAD are **coming soon** — they're paused while the rest of DadCAD settles.

### Sketch

<p align="center">
  <img src="docs/screenshots/desk-sketch.png" width="74%" alt="Sketching a shelf bracket's profile: lines with horizontal and vertical constraints, lengths driven by the variable t, and an angle">
  <img src="docs/screenshots/phone-photo-trace.png" width="24%" alt="Tracing a photo on a phone: the sheet of paper found by itself, a corner being fine-tuned under the magnifier, Letter picked as its size">
</p>

- **Every shape, every way you'd draw it:** line (chained, centerline, from its middle, or lines and arcs in one go), rectangle (2-corner, from the middle, 3-point at any angle, 3-point from the middle, parallelogram), circle (centre, 2-point, 3-point, touching two or three lines or curves), arc (3-point, tangent off a line's end, from its centre), polygon (corners on a circle, flats on a circle like a nut, or from one side), slot (centre to centre, overall length, from its middle, curved through 3 points or round a centre), **ellipse** (whole or part), spline (through points, or pulled by control points), point, dimension and construction geometry. Press to drop a point and slide your finger to fine-tune it, with a live X/Y readout.
<p align="center">
  <img src="docs/screenshots/desk-sketch-tools.png" width="74%" alt="The desktop's sketch tools in one row along the bottom: each family shows the shape used last; Slot's list is open above it with Center to center, Overall, Center point, 3-point arc and Center arc">
  <img src="docs/screenshots/phone-sketch-draw.png" width="24%" alt="On a phone: Draw › Circle open above the five sketch buttons, offering Center, 2-point, 3-point, 2-tangent and 3-tangent circles, with a rectangle, an ellipse and an arc slot drawn">
</p>

- **The tools where your hands are.** On a desktop, one row along the bottom: each family (Line, Rectangle, Circle…) is one button showing the shape you used last — click it for that, its corner (or a right-click) for the others — with the switches (construction, constraints, snap, 3D view) up by Finish. On a phone, five buttons — **Constrain, Dimension, Draw, Modify, More** — each opening a menu like Create's; tap a family in Draw and it starts the shape you used last and shows the others. On a phone a tool goes back to Select when it's done its job (a shape drawn, a corner rounded); **long-press** a tool to keep it on until ✕. ✕ puts a tool down; in Select it leaves the sketch.
- **Size it as you go:** after the last tap the size box is ready — type the numbers (the preview follows) and ✓, or just tap where the next shape starts.
- **Edit like you'd expect:** *Trim* back to the nearest crossings (a circle becomes an arc; what's left keeps its constraints and stays on what cut it), *Extend* a line to the next thing it meets, *Break* a line or arc in two, *Fillet* a corner (tangency and radius added for you), *Chamfer* it off at an angle (the cut is a dimension), *Offset* a whole outline, *Mirror* (copies stay tied to the originals), *Pattern* in a row or round a centre, and *Project* model edges or a face's outline as linked reference geometry that follows the model.
- **Real constraints and dimensions:** join (coincident), horizontal, vertical, parallel, perpendicular, collinear, equal, tangent, concentric, midpoint, on line/curve, symmetric, fix; lengths, distances, radius, diameter and angle. Select what they apply to and they're offered there, or pick one first from *Constrain* and tap what it applies to. **What you pick first stays where it is** and the other comes to it, the size it was. Shared points and horizontal/vertical are added while you draw. Solved by DadCAD's own constraint solver, so dragging moves everything that's tied to it — and when a constraint can't hold, it says exactly which ones clash (or which it only repeats) instead of squashing a line to a point to make it fit.
- **Every constraint shows — and says what it does.** Each one has a small badge beside what it holds (turn them off with *Constraints* to see only those on what's selected). Tap a badge and what it holds lights up, the banner says it in plain words (*"Horizontal: this line stays level"*), and *Remove* takes just that one away. Tap a point to see what it's joined to, and *Disconnect* to take a corner apart.
- **Drag to connect:** drag a point onto another point, the middle of a line, or a line or curve — a tag says what letting go will do (*Let go to join*) — and it's joined there.
- **It says why something won't move:** when a drag is held back, the constraints holding it flash red, a tag by your finger names them (*Held by 20 mm · Lock*), and after you let go there's a button to remove each.
- **It won't let you tie a knot:** a constraint that clashes with ones already there is turned down with their names (*"That clashes with Horizontal"*), with a *Replace* button when swapping them out would work; one that only repeats what's already held says what by.
- **See how constrained it is:** whatever's fixed in place turns green, and a chip by Undo counts how many ways the sketch can still move (*4 free*). Tap it and everything that can still move lights up blue; add dimensions or constraints until it reads *Fully defined* — or don't, a sketch works either way. A constraint that only repeats others is flagged (*1 repeated*) and one tap selects it for deleting.
- **Trace a photo:** take a picture of the part on a sheet of paper and tap *Straighten*: DadCAD finds the paper by itself, takes out the camera's angle *and* the lens's bulge (from how much the paper's edges bow), and sets the scale from the paper size you pick — Letter, A4, Legal, A5, A3 or a card. Drag a corner to fine-tune it with the magnifier, or set the scale with two points on a ruler instead. **Trace edges** then draws the part's outline for you: a dark part on light paper (or the other way round) comes back as sketch lines along its straight sides and smooth curves round its holes and rounds, ready to tidy and extrude.
- **DXF and SVG in and out:** bring a laser, Cricut or drawing file into a sketch as ordinary lines, arcs and splines at true size (it asks for the units when the file doesn't say), and save any sketch or flat face as a DXF, an SVG outline or a filled SVG for laser cutting and vinyl.
- **Profiles found for you:** overlapping shapes and crossing lines become separate tappable regions, and a circle inside a rectangle is a hole.
- **Sketch on any flat face** or an origin plane. A sketch on a face moves with that face when an earlier step changes it.
- **Snapping that finds what you mean** — and says what it found in a tag by your finger:
  - **Points:** *endpoints, centers, midpoints, intersections* (lines, arcs, circles, the axes and the part's edges crossing), a circle's *quadrants*, the *tangent point* on a circle from where a line starts, and the *foot of a square-on line* — each with its own mark (a square on an end, a triangle on a middle, a cross where things cross, a diamond on a quadrant).
  - **Lining up as you draw:** a line goes *horizontal, vertical, square to the line before*, at *45° or any 15° step*, *parallel or perpendicular to any other line* (the one it follows lights up), or *tangent* — touching a circle, or leaving an arc's end smoothly. Pass over a point and dashed guides line you up *level or upright with it*; pass over a line and you can carry on *along its extension*. Where two of these cross near your finger, it lands right on the crossing — a horizontal line that ends exactly above a hole's center.
  - **Equal and round sizes:** a line snaps to *the same length* as another, a circle to *the same size* as another, a rectangle to a *square* — and keeps that as an Equal constraint. Otherwise lengths, diameters and sides round to the grid step, counted from where the shape starts, so they come out round wherever it is.
  - **The part behind the sketch**, as it was when the sketch was drawn: hole and arc centers, corners, edge midpoints and face centers, and every edge to slide *along* or cross — on the sketch's plane or seen straight through it, above or below. Straight edges are true lines and round ones seen square-on true circles. Looking at a hole or a shaft from the side, its **centre line** and its **outline** are there too (*On centre line*, *On outline*), though neither is an edge of the part.
  - **Splines too:** a point snaps anywhere along a spline, or where a line crosses one, and stays on it — reshape the spline and the point (and whatever ends there) follows the curve.
  - **Several snaps on one spot** (a line's end right on another line's middle): press **Tab** to step to the next, and the tag says which — *Endpoint · 1 of 3*. On a phone, hold your finger still and it steps through them; lift when it shows the one you want.
  - **A magnifier on phones:** while your finger places or drags a point, a circle beside it shows that spot three times bigger, snap mark and all, so your finger never hides where the point will land.
  - **Snapped means constrained:** what a point snaps to is kept (on the line, at the intersection, at the quadrant, tangent, parallel, equal…). Suggestions that would clash with what's there are simply left off — the shape is still drawn.
  - **Steady:** a snap holds a little past its reach, so it doesn't flicker at the edge; a finger reaches further than a mouse. Hold **Alt** (or Ctrl / ⌘) to put a point exactly where it is, or switch **Snap** off (beside Finish on a desktop, under *More* on a phone); pick what snaps in Settings → Snapping.
  - **On faces too:** placing a hole, a shape or text on a face snaps to the part's hole centers, corners, edge midpoints and face center (a mark and tag show what before you tap — point into a hole to land on its center).
  - **And when moving things:** drag Move's arrows (or a placed shape's or hole's) and what's moving lines up with the other bodies — a corner flush with another part's side, a post's center level with a base's middle — with a dashed guide to the point it lines up with and a tag saying what it is. Drag the dot and it can land right onto a point. Hold Alt to move freely.

<p align="center">
  <img src="docs/screenshots/desk-move-lineup.png" width="74%" alt="Moving a round post along X on desktop: it stops lined up with the middle of the base's edge, a dashed guide running to that point and a tag reading Lined up with edge midpoint">
  <img src="docs/screenshots/phone-loupe.png" width="24%" alt="Drawing a line on a phone: the finger drags its end onto a circle, and a magnifier beside the finger shows that spot three times bigger, so the finger never hides where the point lands">
</p>
- **Sizes of what you select:** select a line, circle or arc and its length, diameter or radius shows as a dashed tag — tap it to type the exact size and it becomes a dimension.
- **Double-click to resize:** in Select, double-click (or double-tap) a line, circle or arc and the keypad opens on its size: its dimension if it has one (a rectangle side opens the rectangle's width or height), otherwise its length, diameter or radius as it is now — type a number and it becomes a dimension.

### Model

<p align="center">
  <img src="docs/screenshots/desk-hole.png" width="74%" alt="The Hole tool on the bracket's wall leg: two countersunk screw holes, a ring on the bore with its grip and Ø tag, and in Parameters a picture of the countersink with its head Ø, head angle and hole Ø beside their dimension lines">
  <img src="docs/screenshots/phone-hole.png" width="24%" alt="The same holes on a phone: the ring on the bore and its grip on the model, and in Parameters the countersink drawn in section with a value box beside each size">
</p>

The tools, roughly in the order you'll reach for them:

- **Extrude** a sketch: one side, both sides or symmetric. On *Auto* it works out what you mean — a new body out in the open, added on when pulled out of a face, cut when pushed in — or pick new body, join, cut or intersect yourself.
- **Measured before you see it.** Every cut, join, round, bevel and shell is held to what you asked for — the wall as thick, the round as deep, nothing left shut — and one that can't be made is refused with the reason (for a round, the most the edge can take), never handed over wrong.
- **Never stuck.** A step that takes more than ten seconds says which one it is, with a **Stop** button: the part is built without it until you change it. And if the kernel itself ever stops, DadCAD starts a fresh one, rebuilds the part and marks the step that did it, no reload needed.
- **Fillet and chamfer next to earlier ones:** round the top edges, then the side edges (or the other way round) and the roundings meet cleanly — DadCAD rebuilds them in the order that works.
- **Change sizes from what you tap:** select a face or edge and the sizes of the step that made it (a box's width, an extrusion's distance, a hole's diameter) are right there in the action bar to type into.
- **Fillet** and **Chamfer** edges — or every edge of a face, or a whole body, in one pick.
- **Hole:** simple, counterbore, countersink, **heat-set insert** (sized for CNC Kitchen / ruthex inserts) or **nut trap**; through or to a depth, flat-bottomed or drill-pointed, **tapped**, with a **fit** (press · snug · sliding · loose). And for fastening without glue: **crush-rib** press-fit holes, **hex press** pockets for a nut pushed in, **self-tapping** pilots (0.8 × the screw, as EJOT recommend for plastics), **magnet** pockets, **bearing** seats (608, 625, 688…), **dowel** holes and **slots**, **thread-forming lobes** (three ribs a screw cuts into), **square press-fit** holes and **block magnet** pockets. **Repeat** lays every hole you place out in a **row, a grid or a ring** — a count and a spacing you can change later, or drive from a variable. On the model you get a ring on the bore for its Ø and an arrow for its depth; the rest — head Ø and depth, countersink angle, nut flats, bearing seat — are on a **picture of the hole** in Parameters, drawn in section for the kind you picked (counterbored, countersunk, drilled to a point, threaded…), each value beside its dimension line like a drawing. Tap a value or its line to type.
- **Embed hardware with an automatic pause:** tick *Embed* on a nut, magnet or bearing pocket and the part is closed over it; the exported 3MF tells PrusaSlicer to pause on the layer before the pocket is covered, so you drop the part in and print on.
- **Round for printing:** one step that rounds the vertical edges, chamfers the bottom edges (no elephant's foot, no support) and rounds the top — each part optional.
- **Version stamp:** engraves the project name, revision and date (`{name} r{rev} {date}`); the revision goes up by itself each time you export a changed design.
- **Push/Pull** a flat face in or out; **Shell** a solid open; **Add shape**: box, cylinder, tube, sphere, cone, torus, prism or wedge.
- **Text:** emboss or engrave, multi-line, on any flat face or **wrapped round a cylinder**.
- **Move / rotate / copy**, **Pattern** (row, grid or circle) and **Mirror** bodies. Dragging Move's arrows lines the bodies up with the others as they go (see snapping above).
- **Revolve** around a sketch line or axis — even through the middle of a shape: a circle turned round its own diameter makes a ball; **Sweep** a profile along a path or edges; **Loft** between sketches.
- **Combine** bodies (join, cut, intersect), **Split Body** by a plane to print big parts in pieces — with **pegs, dowel holes, dovetail keys** (bowtie keys you print separately and tap in) or **screws into heat-set inserts** (with bosses grown for them in a hollow part) placed across the cut for you — or **Fit to bed**, which cuts a part too big for your printer into equal pieces that each fit, joined the same way. **Split Face** along a sketch to push/pull just part of it.
- **Scale** bodies by a factor (×25.4 turns a part modelled in inches into millimetres), about their base or the origin.
- **Paint** faces or whole bodies for multi-colour prints: the colours travel with the body through moves, patterns and joins, and the 3MF carries them (below).
- **Draft** walls a few degrees; **Teardrop** sideways holes; **Delete body** (it's a step, so it can come back).

### Construction planes, axes and points

<p align="center">
  <img src="docs/screenshots/desk-construct.png" width="74%" alt="Construction geometry on the shelf bracket: a midplane between its sides, an axis down a screw hole, and a plane hinged on the shelf's far edge being set to 30° with its turn arrow">
  <img src="docs/screenshots/phone-construct.png" width="24%" alt="The Construct menu on a phone: Planes, Axes and Points, over the bracket with its construction geometry">
</p>

References to build on, from the **Construct** button. They aren't part of the solid, and they follow the model when it changes.

- **Planes:** **Offset Plane** (a set distance from a face or plane), **Plane at Angle** (hinged on an edge or axis — positive opens it like a lid), **Midplane** (halfway between two faces, or splitting the angle between them), **Plane Through 3 Points** and **Tangent Plane** (touching a shaft or hole).
- **Axes:** along a straight edge or **down the middle of a hole or shaft**, through two points, square to a face, or where two planes meet.
- **Points:** at a corner, an edge's middle or a round edge's centre, or halfway between two points.
- **Use them** to sketch on (and place shapes, text and holes), to **Mirror** across or **Split** along, and to **Pattern**, **Move** or **Revolve** round — a point can be Move's pivot or the centre of a circular pattern. Tap one for Sketch, Mirror, Split or Pattern round; hide or show them in Bodies & Sketches. Deleting one that steps are built on doesn't break them: it's kept out of sight for those steps (like a deleted sketch), and *Restore* in the timeline brings it back. A step that fails because what it's built on is gone, switched off or now comes after it offers *Restore what it's built on*.
- **Project them into a sketch** with the sketcher's Project tool: a point comes in as a point, an axis as a line (or a point where it goes straight through), a plane as the line where it cuts the sketch — linked, so they follow when the construction moves.
- Angled and tangent planes turn with the same **curved arrow** as rotations: drag it round, or tap its value to type.

### Change anything later

<p align="center">
  <img src="docs/screenshots/desk-fillet.png" width="74%" alt="Editing a fillet on the shelf bracket: the rounded ends picked, a ball on the rounding with the radius on its tag, and in the panel">
</p>

- **Timeline** along the bottom — hidden until you want it: tap the history-clock button at the bottom right of the view to show it (and again to tuck it away). With every step showing, a tap anywhere else tucks it away too; rolled back, it stays until you tap the button. Tap any step to edit it; long-press (or right-click) to rename, suppress, delete or **roll back to here** and insert steps earlier. Tap a dot between steps (or drag the slider) to step back through your history.
- **Variables** (Settings → This part → Variables): name a size once (`wall`, `bolt_d`), type that name into any size box or sketch dimension, and change it in one place.
- **Expressions everywhere:** `25.4*2`, `3/8in`, `1in + 2mm`, `sqrt(2)*10`, `wall*2`.
- **Undo / redo** for everything — the big buttons at the bottom left of the view, or Ctrl/⌘+Z and Ctrl/⌘+Y.

### Ready for the printer

<p align="center">
  <img src="docs/screenshots/desk-print-check.png" width="49%" alt="Print check on the shelf bracket: 1 thing to fix first, Lay it on its back with Turn it, then three numbered lines with a Fix each; the same numbers are pinned on the part">
  <img src="docs/screenshots/desk-print-card.png" width="49%" alt="The first line opened: Shelf hangs in the air, a small drawing of what goes wrong and what works, why, and three ways out: Lay it on its back, Fill underneath at 45°, Leave it, I'll use supports">
  <img src="docs/screenshots/desk-test-print.png" width="49%" alt="Test print: one screw hole of the bracket cut out by itself in four sizes, each marked with its size, about 3 g of plastic">
  <img src="docs/screenshots/desk-strength.png" width="49%" alt="Strength: the layers drawn on the bracket and a pull marked on its shelf, which pulls the layers apart, with Turn it the strong way">
</p>
<p align="center">
  <img src="docs/screenshots/desk-paint.png" width="74%" alt="Painting the Pi case for a multi-colour print: its front face picked and painted black from a row of filament colours, the lid's top already white">
</p>

- **Export 3MF** (best for slicers — every body its own object, with its colour), **STL** or **STEP**; draft, normal or fine. On a phone or tablet, **Send it → Share** hands the file to the share sheet — straight into the slicer app, AirDrop or Files — instead of a download you then have to find.
- **Printed versions.** Every STL or 3MF you export keeps a snapshot of the part as it was, with a picture and a note you can add later ("too tight", "perfect"). *File → Printed versions* lists them: open one as a copy to compare, or put the part back to it (one undo).
- **Clean thread files.** Threads are exported from the same even grid the view draws them with, stitched watertight to the faces beside them: no folded triangles, and an M8 bolt exports in under half a second.
- **A quick check before every STL / 3MF:** the Print check, on its own. All good goes straight through; otherwise it says what won't come out right, with a *Fix* for each, and *Export anyway* is always there.
- **Multi-colour 3MF:** painted faces and bodies of different colours come out as a 3MF colour group, with every triangle also painted the way PrusaSlicer, Bambu Studio and OrcaSlicer read it — each colour on its own filament, numbered in the Export dialog.
- **Print check** (`P`) reads the part the way a printer will and lists what to put right, worst first: *3 things to fix first*. Each has a number, and the same number is pinned to the spot on the part. Tap one and it opens with a small picture of what goes wrong and what works, a sentence or two on why, and where DadCAD can do it, a button that does: a 45° fill under a ledge, a pillar or a thin snap-off wall under a bridge, a pointed top for a sideways hole, a thicker wall, a bevel where a round starts on the bed. Each fix is an ordinary step. *It's meant to be* takes one off the list. What it looks for: a closed solid, a part that fits your printer and stands on the bed, anything hanging in the air, walls, slots, pins, holes and text that are too small, and parts so close that they print as one.
- **Which way up:** when the part prints better another way, the check says so at the top (*Lay it on its back. Clears 2 and 3*) and turns it for you.
- **Strength:** a print splits most easily between its layers. Mark a **pull**, a **bend** or a **twist** on a face and the check draws the layers and says whether they run with it or across it.
- **Test print:** tap a hole, a peg, a thread or a clip and DadCAD cuts out just that piece, in up to seven sizes, each marked with its number. A few grams and a quarter of an hour, instead of the whole part. Say which one fits and that size goes into the design, or into every export for this printer.
- **Calibrate your printer** (Settings → Printer): three small prints find out how much tighter holes come out upright and on their side, how much room threads need, and the steepest slope and longest bridge it manages. Exports and the Print check go by what you found.
- **One set of rules.** The check before an export is the same check, so the two never disagree. Every limit, and where it comes from, is in [What the Print check goes by](docs/printing.md).
- **Fits that fit:** Hole → Fit adds the right room for what goes in it; threads carry a print clearance; heat-set insert and nut-trap holes are sized for the real hardware.
- **Adjust for my printer**, when you export: every round hole in the STL or 3MF is made wider, and every thread looser, by what your printer needs. Your design keeps its true sizes, and STEP stays exact.
- **Reference bodies** are drawn ghosted and never exported — a board, a motor or the thing your part clips onto, there to design round. Any body can be made one (long-press → *Reference*).

### Threads, gears, hinges and more

<p align="center">
  <img src="docs/screenshots/desk-thread.png" width="49%" alt="Editing the thread on an M10 bolt with a washer and nut: a band round the shank with a grip at each end, and in Parameters a picture of the thread with its Ø, pitch and print clearance">
  <img src="docs/screenshots/desk-mechanisms.png" width="49%" alt="A meshing herringbone gear pair, a print-in-place hinge and a knurled thumb wheel with a tapped M6 hole">
</p>

- **Threads that actually screw together.** Pick a round face and DadCAD works out whether it's a shaft or a hole and suggests the size from its diameter (a Ø10 shaft → M10×1.5; a Ø6.65 hole → internal M8×1.25). Full ISO metric coarse and fine, UNC and UNF from #2 to 1½", or any custom size; left-hand and partial-length too.
- **Print clearance** (0.15 mm per side by default) shrinks external threads and grows internal ones so printed parts thread together — 0.2–0.25 mm for a looser FDM fit, 0.05–0.1 for resin. Threads are real geometry (the ISO 68-1 / UTS profile), so they survive booleans and export to STEP.
- **Quick to work with:** real threads and knurls are kept between sessions and reused by undo / redo, so threaded parts stay responsive, even on a phone. For the lightest view, *Settings → Threads & knurling in the view → Quick look* draws them as lines (exports always get the real thing).
- **Gears:** involute spur, helical or herringbone, with bore and backlash; gears with the same module mesh, and the panel gives the centre distance.
- **Hinges** that print flat and already assembled, with countersunk screw holes.
- **Snap-fits** that tell you whether the hook bends too far for your material (PLA ≈ 2 %, PETG ≈ 4 %, ABS/ASA ≈ 5 %, nylon ≈ 8 %).
- **Knurling** for knobs and thumb screws, diamond or straight.

### Hardware and boards

<p align="center">
  <img src="docs/screenshots/desk-library.png" width="49%" alt="A Raspberry Pi 4 from the library standing on printed standoffs on a base plate, with a 608 bearing and an M4 screw — all ghosted, tagged REF in Bodies &amp; Sketches">
  <img src="docs/screenshots/phone-sketch-dof.png" width="24%" alt="On a phone: a sketch with its fixed edge green and what can still move lit up blue, the chip reading 4 free">
  <img src="docs/screenshots/phone-export-fit.png" width="24%" alt="Exporting the bolt and nut on a phone: Automatically Adjust Tolerances for My Printer turned on, a Tolerance Adjustment of 0.2 mm for holes and a Thread Tolerance Adjustment of 0.1 mm a side for both threads">
</p>

- **Create › Library** drops in the real thing to design round: socket head screws, hex nuts and washers (ISO, M2–M8), heat-set inserts, disc magnets, ball bearings, and boards — Raspberry Pi 4, 5, Zero 2 W and Pico, Arduino Uno and Nano, ESP32-DevKitC, Wemos D1 mini and an LM2596 buck converter, sized from the makers' drawings.
- They come in as **reference bodies**: ghosted, measurable, never printed. A board can stand on **printed standoffs** that join the face below, each with a pilot hole for the board's screws.

> Tip: for heat-set inserts pick **Hole → Insert** and the size (M2–M6): the hole is sized for standard CNC Kitchen / ruthex inserts, flat-bottomed and a millimetre deeper than the insert. **Nut trap** sinks a hex pocket for an ISO nut over its bolt hole.

### Inspect

Three tools: **Measure**, **Section** and the [Print check](#ready-for-the-printer).

<p align="center">
  <img src="docs/screenshots/desk-section.png" width="74%" alt="A section through the M10 bolt, washer and nut: the cut faces hatched in each body's colour, showing the threads engaged, and the cut's tab on the model to drag it through the part">
</p>

- **Measure** (`M`) starts with the whole part: its size and what it weighs in your plastic. Tap one thing and it says what it is: *Round hole Ø5.2 mm, 12 deep*, *Wall 2 mm thick here*. Tap two for how far apart they are, drawn on the part, with how far that runs along X, Y and Z; two holes give centre to centre, two flat faces the angle between them.
- **Section** cuts the part open from the front, the side or the top. Drag the slider, or tap the part to cut there; a hole is cut through its middle. The cut is hatched in each body's colour, with its area.
- **See-through** bodies and **X-ray** (`X`) to look inside without cutting.

### Meshes become editable parts

<p align="center">
  <img src="docs/screenshots/desk-mesh-review.png" width="74%" alt="Importing the shelf bracket in the main view on desktop: the Fillet 4 mm chip tapped and its round lit up on the mesh, with Leave it in the solid, the mesh / what it became switch and the choice of steps, solid or mesh">
  <img src="docs/screenshots/desk-mesh-import.png" width="74%" alt="The shelf bracket brought in: a rebuilt solid with its fillets and countersunk holes as steps on the timeline">
  <img src="docs/screenshots/desk-mesh-sketch.png" width="74%" alt="A mounting plate brought in from an STL: its sketch fully defined at 80 × 50 round its centre, and on the timeline M3 clearance holes, a nut trap M3 and heat-set inserts M3">
  <img src="docs/screenshots/phone-mesh-review.png" width="24%" alt="Importing the Pi case on a phone: the mesh in the view with its rounded corners lit as steps, the review along the bottom">
  <img src="docs/screenshots/phone-mesh-import.png" width="24%" alt="The Pi case brought in on a phone: an editable solid, its rounded corners and screw-post holes as steps">
</p>

Import an STL, 3MF or OBJ — drop it on the window, or pick it from the logo menu — and DadCAD **reverse-engineers it into a real solid** on the way in. There's nothing you have to set. The mesh is **on screen at once, in the main view**, where it'll go; its faces colour in as they're found (marigold: a step; light: a real face; teal: flat facets) and its steps appear as chips as they check out, with one plain line saying where it stands ("4 sketches, 2 steps").

- **Confirm whenever you like.** It brings in the best result checked so far — the mesh, then the plain solid (checked and offered first), then the steps — and the work carries on. When something better is ready a chip offers **Swap in**: one undoable step, as long as you haven't built on the import since.
- **A review you can question.** Tap a step and its faces light up; **Leave it in the solid** if you don't want it as a step. Flip between **the mesh and what it became**. Spots where the rebuilt part still misses the mesh are listed with how far off each is — tap one to fly there. Bring it in as **Steps** (the editable solid), a plain **Solid**, or the **Mesh** itself; under *More*, the **tolerance** (Auto is right nearly every time) and an STL's units.
- **Nothing worked out twice.** Switching Steps / Solid or trying another tolerance starts from what's already known, and a file you've imported before comes back at once (the last dozen are remembered on the device). The same file gives the same part on a phone as on a desktop, only slower.

- **Real faces, not triangles.** Flat, round, conical, ball and doughnut-shaped faces are found and rebuilt exactly, so you can push/pull, sketch on, drill and measure them — on a small part cut coarsely too: when a mesh's rounds can't keep the tolerance its size would ask for, Auto loosens to the one its own facets were cut to, so a 32-sided boss on a 5 mm part is still one round face.
- **The steps that made it.** A part that's a sketch pushed up — in layers, with pockets cut into it — comes back as those sketches and extrusions; a turned part as a profile sketch revolved round its axis; a part with pieces running other ways (ribs, bosses, a curled arm) as its main body plus a sketch for each piece. Change a sketch or a distance and the part follows. A piece that isn't a sketch pushed or turned (a dome, a freeform grip) comes in as a solid joined onto the sketches, so the rest is still yours to change. (Otherwise the base comes in as one rebuilt solid.)
- **Sketches you can drive.** Every recovered sketch is fully defined, in round numbers: lines horizontal and vertical, arcs tangent, equal holes equal, symmetric outlines symmetric, its origin on the centre of symmetry or the main hole, and sizes of 40, not 39.9987. Double-click a size, type a new one, and the part follows.
- **Holes named for what they're for.** A hole comes back as the Hole tool would make it: an *M3 clearance hole* (Ø3 with a sliding fit), a *Heat-set insert M3*, a *Counterbore for M4 cap screw*, a *Nut trap M3* (the hex pocket and the bolt hole as one step), a *Magnet pocket 6 × 3*, a *Bearing seat 608*, a *Pilot hole M3*. Change M3 to M4 in its panel and every size follows. A hole that doesn't match a preset stays the size it measures.
- **Stand it square.** A part saved tilted (turned to print without supports, or just exported at an angle) is offered *Stand it square* in the review: one tap turns it so its main faces lie on the axes, and its sketches sit on the usual planes.
- **Make this a step.** A round, hole or pocket the import left in the solid — or one in a STEP file — can be made a step later: tap it and the action bar offers *Make this a step*. DadCAD takes just that one out, checks the solid without it plus the step against the solid, and puts the step in after the import (one undo). Your tap is the hint it was missing.
- **Fillets, chamfers, holes and threads come back as steps.** Change their size, or delete them to take them off. Threads are matched to the closest standard size (ISO coarse/fine, UNC, UNF) with the print clearance they were made with — as if made with the Thread tool; a threaded hole is a tapped Hole step.
- **Rounds on rounds.** Rounds that meet come off together: three rounds meeting in a ball at a box's corner, or the round along a wall's top that runs on round the fillet down an inside corner — with the little scraps of surface a CAD program leaves where they meet — and go back on in the order they were made, the corner fillet first. Fillets still in the rebuilt solid after that are looked for again on the rebuilt solid itself, taken off it and put back as steps ahead of the others.
- **It matches the mesh, surface for surface.** DadCAD puts the steps back on with its own engine and measures the result against every corner of the mesh, not just its volume. A step that would move the surface stays part of the solid; a face that won't fit closely is rebuilt from the mesh's own facets, just there. Where fillets meet, DadCAD rounds the corner its own way, within a fifth of the fillet's size of the file's. Anything that wouldn't go back on cleanly stays part of the solid (or, for a tiny fillet or chamfer, is left sharp — you're told which).
- **Units, guessed sensibly:** STL and OBJ files don't say what units they're in, so DadCAD reads them as millimetres unless that would make the part microscopic — less than a 2 mm cube is probably inches, as Bambu Studio and OrcaSlicer read it — and *More* shows the size each choice would give. 3MF objects come in where they sat on the plate — several at once on a desktop.
- **Pockets and slots, two-distance chamfers and freeform patches:** flat-floored pockets and slots of any outline, letters sunk into a side included, come back as a sketch and a cut you can edit, unequal chamfers as two-distance chamfers, and freeform areas as a few smooth surface patches instead of thousands of facets.
- **Shapes stacked, not joined.** Plenty of files are written as the shapes they were built from — a stem pushed into a cup, a pin through a block, letters sunk into a plate — each a closed piece of its own, overlapping the others, or bodies that share a wall drawn once for each. DadCAD joins them into one before it looks for faces, as a slicer does when it prints, and says so in the review; pieces apart come in side by side.
- **Small repairs on the way:** gaps closed, flipped triangles turned round, paper-thin leftovers dropped, cracks of no width (a wall run on past a floor and back) ignored, hollow insides kept as cavities. Where a triangle's corner sits on another's edge (OpenSCAD and Tinkercad exports are full of them) the edge is split so they meet, rather than the crack being skinned over; stray facets stuck to the surface by one edge are dropped.
- **Damaged files get a plain answer.** A triangle with a corner that isn't a number is left out (the review says how many), a text STL with one bad line loses only that facet, and a file too broken to read says what's wrong with it — never a hang or a part that won't open. Tested on 74 real downloads and 20,600 deliberately broken files.
- **Turned parts as a turned sketch.** A part that's the same all the way round (a knob, a nozzle, a funnel) comes back as one profile sketch spun round its axis — lines, arcs and smooth curves — with its threads as Thread steps. Cut coarsely, it still comes back at its true size (the profile follows the mesh's corners, which lie on the round faces, not its flat sides), and a taper is sized by its ends: Ø5 at the top, Ø4.5 at the foot, 2.9 tall.
- **Holes as holes.** Plain, counterbored and countersunk holes and hex nut traps come back as Hole steps — a through hole countersunk on one side and chamfered on the other as a countersunk hole with a chamfer on its far edge. Equal holes in a row, a grid or a ring come back as one hole and a count (a bracket's eight counterbored holes: two Hole steps, each a 2 × 2 grid), and a hole printed on its side with a pointed roof as a round hole and a **Teardrop** step.
- **Rounds the fitter split up.** A round between two flat faces that the face finder saw as a few narrow strips (common on printed brackets) is put back together as one rounded edge, and a round that eases into its faces rather than being a perfect circle comes back as the fillet that fits it best.
- **Sculpted or scanned shapes stay meshes** — there's nothing flat or round to find — and you can still move, cut, combine and print them; bring one in straight away and DadCAD tries smooth surfaces meanwhile, offering them as a swap if they take. Choosing **Mesh** does the same for any import. A mesh of any size can be kept: its flat areas are whole faces you can pick and sketch on, no lines are drawn over its facets, and cutting or joining it takes under a second. Past 20,000 triangles it's thinned, and the review says how far that moved the surface (at most 0.05 mm on a ball of 460,000).
- Exports from CAD work best. The recognition engine is a TypeScript port of [Unfacet](https://github.com/au12/unfacet), extended with feature recognition, and it runs on your device, offline.

### OpenSCAD files become real solids

Import a `.scad` file and DadCAD **runs it itself** — variables, modules, functions, `for` loops, list comprehensions, `let`, recursion — and builds what it makes as true solids: round holes stay round, so they're real cylinders you can fillet, thread or measure, not a mesh.

- **Its Customizer settings become the step's settings.** `width = 60; // [20:200]` is a number with a slider, `// [M3, M4]` a menu, `true` / `false` a switch, `/* [Groups] */` headings — tap the step in the timeline to change them, on your phone or anywhere. Type one of the part's variables into any of them to drive it from *Variables*.
- **What it makes:** `cube`, `sphere`, `cylinder` (a few-sided `$fn` makes the prism, as for hex nut traps), `polyhedron`, `square`, `circle`, `polygon`, `text`, `linear_extrude` (with twist and taper), `rotate_extrude`, every transform (`translate`, `rotate`, `scale` — a scaled sphere is an ellipsoid, a scaled cylinder an elliptic one — `mirror`, `multmatrix`), `union` / `difference` / `intersection`, `offset` (round, sharp or chamfered), `hull`, `minkowski` and `resize`.
- **`hull()` stays exact where it can:** a hull of circles, or of upright cylinders and boxes (the classic rounded plate), has true arcs and real round faces; a hull of balls or of mixed shapes is worked out from finely spaced points, with flat facets far smaller than a printer's lines.
- **`minkowski()` is exact for the usual jobs:** with a sphere it grows the rest by its radius — real round edges and ball corners, the classic way to round a box; with an upright cylinder on an upright shape it rounds the corners and adds the height; in 2D with a circle it's a true round offset. Convex shapes (cubes, polyhedra, hulls) sum exactly too; other combinations are turned away with the reason.
- **`resize()`** scales to the size asked, as OpenSCAD does (`auto` included), from the shape's exact extent.
- **`text()`** uses DadCAD's font (the file's `font` is ignored) at OpenSCAD's size, with `halign`, `valign` and `spacing`.
- **What it can't, yet:** `import()`, `surface()`, `projection()` and libraries pulled in with `include` / `use` (BOSL2 and friends). A file that uses any of them is turned away before anything changes, with a list of what and on which lines.
- DadCAD's own interpreter, written for it — no OpenSCAD inside, nothing to install, and it works offline.

### Bodies and simple assemblies

- Every solid is a **body** with its own name and colour; group bodies into **components** and show or hide them together.
- Where two bodies share a face it's drawn in **zebra stripes** of both colours, so you can see where each one ends.
- **3MF export keeps every body as its own object** (with its colour): your slicer gets a ready-to-arrange multi-part plate.

### Files, saving and sharing

- **Autosaves** to the device and syncs to your server in the background; the cloud icon shows the status (tap it to save now), and says *on this device only* whenever the server hasn't got the latest. Put DadCAD away on a phone (another app, the lock button) and what you just did is saved on the spot. DadCAD asks the browser to keep its storage, so a phone short of space doesn't clear your parts.
- **Phone, tablet and desktop on the same part.** Pick up the phone after working on the desktop and it's brought up to date where you left it. If both changed the part before either saved, the second is asked which to keep — **Keep both** keeps the other device's version beside yours as "… (other device)" — so nobody's work is quietly overwritten.
- **Import** STEP (exact, assemblies too), STL / 3MF / OBJ (rebuilt, above), OpenSCAD `.scad` (run and built, above) and `.dadcad` projects — into the part you're in, or from *Your parts* as a new part. (On an iPhone or iPad the picker shows every file, since iOS won't let a web app list these types — pick the one you want and DadCAD reads it.)
- **Drop a file on the window** — any of those, or a picture or a drawing: a picture opens the photo tool to trace and an SVG or DXF becomes sketch lines, in the sketch you're in or a new one on the plane you picked (else the top plane).
- **Paste a picture or an SVG** (Ctrl / ⌘ + V): a screenshot or a product photo goes straight to the photo tool; an SVG copied from a drawing program becomes sketch lines.
- **Thumbnails:** every part gets a clean ¾-view picture in the parts grid, and exported 3MF files carry it, so slicers and file browsers show what's inside.
- **Share link** (tap the logo → Share link): anyone can open the part on a phone, without an account — orbit, measure, section, print check, download STL / 3MF / STEP, or **Copy to my parts**. They can't change yours; it shows your latest saved version, and **Stop sharing** turns it off.

---


## Install

### iPhone, iPad and Android

DadCAD as an app needs no server and no network: get `DadCAD-….apk` for Android from the [latest release](https://github.com/au12/dadcad/releases/latest). For iPhone and iPad there's an unsigned `.ipa` there to sideload. It's the same DadCAD as in a browser. If you do run a server (below), connect the app to it under *Settings → Server*, and your parts are on both. [More about the apps](docs/apps.md).

### Docker (one line)

```bash
docker run -d --name dadcad \
  -p 3000:3000 \
  -v /path/to/dadcad-data:/data \
  --restart unless-stopped \
  ghcr.io/au12/dadcad:latest
```

Open `http://<server-ip>:3000`.

### Docker Compose

```yaml
services:
  dadcad:
    image: ghcr.io/au12/dadcad:latest
    container_name: dadcad
    ports:
      - "3000:3000"
    volumes:
      - ./dadcad-data:/data
    environment:
      # optional: require a login (skip if your reverse proxy handles auth)
      # BASIC_AUTH_USER: dad
      # BASIC_AUTH_PASS: change-me
    restart: unless-stopped
```

### Unraid

An Unraid template lives at [`unraid/dadcad.xml`](unraid/dadcad.xml). Either:

1. **Docker → Add Container → Template:** paste the raw URL `https://raw.githubusercontent.com/au12/DadCAD/main/unraid/dadcad.xml`, or
2. copy the XML to `/boot/config/plugins/dockerMan/templates-user/my-DadCAD.xml` and pick **DadCAD** from the template dropdown.

Defaults: port `3000`, projects in `/mnt/user/appdata/dadcad`.

### Environment variables

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3000` | HTTP port inside the container |
| `DATA_DIR` | `/data` | Where projects are stored (`projects/*.dadcad`, deleted ones go to `trash/`, share links in `shares.json`) |
| `BASIC_AUTH_USER` / `BASIC_AUTH_PASS` | *(unset)* | Optional HTTP basic auth: the app and the project API ask for it; share links, `/api/shared` and the static app files (JS, CSS, icons) stay public so shared parts open for anyone you send a link to |
| `MAX_UPLOAD_MB` | `64` | Largest project the server accepts (imported STEP/STL live inside the project) |

### HTTPS, reverse proxy and installing the app

Browsers only allow offline mode and "Install app" over **HTTPS** (or on `localhost`). Put DadCAD behind your reverse proxy — Nginx Proxy Manager, Caddy, Traefik, SWAG all work with no special config:

- **Nginx Proxy Manager:** new proxy host → `cad.yourdomain.com` → `http://<unraid-ip>:3000`, request a Let's Encrypt cert, enable *Force SSL*. Done.
- **Caddy:** `cad.yourdomain.com { reverse_proxy 192.168.1.10:3000 }`
- Serving from a sub-path (e.g. `https://home.example.com/dadcad/`) works too; the app uses relative URLs.

Then on your phone: open the site → *Share → Add to Home Screen* (iOS) or *⋮ → Install app* (Android/Chrome/Edge). On desktop, use the install icon in the address bar.

---

## Using DadCAD

### Your first part in 60 seconds
1. Tap **Sketch** and tap the floor plane (or any flat face).
2. The **Rectangle** tool is ready. Tap one corner (hold and slide to fine-tune it), then the other. Tap the size at the top and key in the width, tap **H** and key in the height, then **✓** (on a computer just type: width, `Tab`, height, `Enter`).
3. Draw a **Circle** inside it if you want a hole. It's a hole automatically.
4. Tap **Finish**, then **Extrude** in the action bar. Drag the arrow, or tap its value and key in the distance. Tap **Confirm**.
5. Tap an edge → **Fillet**. Tap the top face → **Hole**. Tap a round face → **Thread**.
6. Tap the **DadCAD logo** (top left) → **Export** → **3MF**, and send it to your slicer.

### Working with a tool
While a tool is open the top bar is its bar: the red **✕** cancels, the tool's name is in the middle (hold it to see what the tool does), the **sliders** button shows or hides its Parameters — every value the tool has, open when the tool starts (on a phone, drag its handle up for more room or down to put it away, or tap the model to tuck it into that button: while the tool still waits for its first pick that tap picks too, otherwise the keypad opens on the tool's first size tag) — and **Confirm** applies it, refusing politely if something it needs isn't picked yet. The banner under the bar says what to tap next, or what's wrong. Mirror draws its plane on the model and Revolve its axis. If a change breaks a later step, a toast names it (with *Show* and *Undo*) and the timeline button gets a red dot.

- **Sizes are on the model.** Each arrow shows its value in a tag — drag the arrow, or tap the tag to key in a number.
- **Position and rotation** use a dot with X, Y and Z arrows: drag an arrow to slide along it, drag the dot to slide on the plane, and tap the dot (it's the rotate button) to turn with one curved arrow lying in the plane it turns in, coloured for its axis, with that circle and the axis itself drawn in 3D — the dot then becomes a red ✕ back to the arrows. The arrows are drawn as they really lie in space: shorter the more they point into or out of the screen, darker pointing away, fading out when end-on. In Move the arrows are always out; in other tools only a small move dot shows until you tap it, and then **Confirm** (or Enter) keeps the move and **✕** (or Esc) puts it back.
- **Picks** (edges, faces, bodies, shapes) are listed under the **Selections** button beside Bodies & Sketches, where you can remove or clear them.
- **Numbers go in with DadCAD's keypad**, everywhere: sums (`40/2`), units (`3/8in`), brackets and your variables are keys. ✓ applies, ✕ puts the old value back, ⌨ swaps to the device keyboard. **Next** (the key above ✓, or `Tab`) goes on to the next size — the tool's next tag, the sketch's next dimension, the next box in the panel — and the view slides to keep the size and what it changes in sight above the keypad. With a real keyboard, just type.

### Gestures & shortcuts

| | Touch | Mouse / keyboard |
|---|---|---|
| Orbit | one-finger drag | left-drag, Shift+middle-drag |
| Pan | two-finger drag | right- or middle-drag, Shift+drag |
| Zoom | pinch | wheel (zooms to cursor), trackpad pinch |
| Trackpad (*Settings → Display → Trackpad* on) | — | two-finger scroll slides the view, pinch zooms, click-and-drag turns it |
| Select | tap (taps add to the selection) | click (Shift/Ctrl adds) |
| Look square-on at a face or plane | double-tap it | double-click it |
| Change a sketch line's or circle's size (Select) | double-tap it | double-click it |
| Sketch on a face or plane | tap it, then *Sketch* | click it, then *Sketch* |
| Body menu | long-press a body, or tap it in Bodies & Sketches | right-click a body, or click it in Bodies & Sketches |
| Sketch menu (edit, extrude, hide, rename, delete) | long-press a sketch's shape or line | right-click a sketch's shape or line |
| Feature menu (timeline) | long-press a step | right-click a step |
| Views | view cube (tap a face, edge or corner; drag it to turn the view) | `0` iso · `1` front · `3` right · `7` top · `Shift+F` fit to what you're working on (again: everything) |

**Anywhere:** `Ctrl/⌘+K` or `/` command search.

**Model mode:** `S` search · `K` sketch · `X` X-ray · `E` extrude · `R` revolve · `Q` push/pull · `F` fillet · `C` chamfer · `H` hole · `T` thread · `M` measure · `P` print check · `Del` delete what's selected (bodies, or the sketches of selected shapes and lines) · `Esc` clear/cancel · `Ctrl+Z / Ctrl+Y` undo/redo · `Ctrl+S` save now.

**Sketch mode:** `L` line · `R` rectangle · `C` circle · `A` arc · `P` polygon · `O` slot · `E` ellipse · `N` spline (each starts the shape of that family you used last; right-click its button for the others) · `D` dimension · `T` trim · `F` fillet · `M` mirror · `S` select · double-click a line, circle or arc to type its size · `X` construction toggle · after the last click the size box is ready — type, `Tab` between fields · `Enter` finish the shape · `Esc` cancel the pending shape / end a line chain / back to select · `Del` delete selection.

### Units
Each part is millimetres or inches (Settings → This part → *New parts start in*). Units lock once a part has features so nothing changes size underneath you — but you can always type explicit units: `3/8in`, `12mm`, `1ft`. Thread sizes and print clearances are always in millimetres.

---

## How it works

```
┌───────────────────────────── browser / PWA ──────────────────────────────┐
│  UI (TypeScript, no framework)        Three.js viewport, touch gestures  │
│  Sketcher ── own solver (TypeScript)  IndexedDB autosave ↔ /api sync     │
│        │ document JSON (feature timeline)                                 │
│        ▼                                                                  │
│  Web Worker: geometry engine ── WASMLib: SMLib (7 MB WASM)                │
│   • reads STEP itself; mesh import rebuilds solids in a worker of its own │
│   • re-evaluates only what changed (per-feature cache)                    │
│   • returns meshes + face/edge maps for picking                           │
│   • mid-drag: quick previews on meshes ── Manifold (0.5 MB WASM)          │
└──────────────────────────────────────────────────────────────────────────┘
                      │  HTTPS (only for sync)
┌─────────────── Docker: node server.mjs (zero dependencies) ──────────────┐
│  static files (pre-compressed brotli/gzip) · /api/projects · /data        │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Geometry:** NVIDIA's SMLib B-rep kernel (Apache-2.0), built from source to WebAssembly as [WASMLib](https://github.com/au12/WASMLib) — exact fillets, booleans, sweeps and STEP export, not mesh approximations, in a third of OpenCascade's size, and quicker on knurls, text, gears, tapped holes and meshing. DadCAD reads STEP files itself (assemblies too) and rebuilds meshes as solids on the same kernel; since v0.17 OpenCascade isn't in the app at all. The engine reaches the kernel through one interface (`src/kernel/geom`), so kernels can be swapped and compared on the same parts ([docs/kernel.md](docs/kernel.md)) — OpenCascade 7 and 8 and smlibwasm stay as test-only backends for that.
- **Quick previews:** [Manifold](https://github.com/elalish/manifold) cuts and joins the meshes already on screen while you drag a size; the kernel builds the exact part when you let go. The preview is only drawn — never saved, exported, measured or built on.
- **Sketch solver:** DadCAD's own (MIT, plain TypeScript, `src/core/solve`). It merges what's simply equal before iterating, splits the sketch into independent pieces, solves each with sparse Levenberg–Marquardt (with fallbacks for the awkward ones), and works out exactly which constraints repeat or clash. It runs on the UI thread so dragging is instant, and in the worker when parameters change. Against FreeCAD's planegcs, which it replaced, on thousands of random sketches: it solves everything planegcs does and more (started 100 mm off a known answer: 600 of 600 against 441), never by squashing geometry, about 1.6× faster to solve and 11× faster to say what's still free. How it works and how to add to it: [docs/solver.md](docs/solver.md).
- **Everything runs on your device.** The server just stores files and serves the app; all modeling happens client-side, so a Raspberry Pi can host it.
- **Feature references** (which edge you filleted, which face you shelled) are stored as points on the geometry and re-matched after upstream edits. If something moves a long way, the feature shows a warning and you re-pick.
- **Project format:** `.dadcad` is plain, human-readable JSON — easy to back up, diff and script.

### API
| Method | Path | |
|---|---|---|
| `GET` | `/api/health` | `{ ok, version }` |
| `GET` | `/api/projects` | list: id, name, modified, thumbnail |
| `GET` | `/api/projects/:id` | the project JSON (`?meta=1`: just `{ id, name, modified }`) |
| `PUT` | `/api/projects/:id` | save. With `X-DadCAD-Base: <modified>` (the version it was made from), a save made from an older version than the server's is refused with `409` and `conflict: true`; without it, an older copy is refused with `409`. `X-DadCAD-Force: 1` saves regardless |
| `DELETE` | `/api/projects/:id` | moves the file to `/data/trash` (and turns off its share links) |
| `GET` / `POST` / `DELETE` | `/api/projects/:id/share` | the part's share token / make one / turn sharing off |
| `POST` | `/api/devices` | connect a phone: `{ name }` with the password and an `X-DadCAD-App: 1` header gives `{ id, token }`; the token then stands in for the password (`Authorization: Bearer …`) |
| `GET` / `DELETE` | `/api/devices`, `/api/devices/:id` | the phones connected / sign one out (`me`: the one asking) |
| `GET` | `/api/shared/:token` | the shared part, read-only — **no auth** |

---

## Development

```bash
npm install
npm run dev          # Vite dev server on :5173 (proxies /api to :3000)
node server/server.mjs   # in another terminal, for sync
npm run build        # type-check, bundle, pre-compress into dist/
npm start            # serve dist/ + API on :3000
npm test             # engine tests (WASMLib in Node): modelling, export, STEP, mesh import, connectors, paint, supports…
node scripts/corpus.mjs      # fetch the import test corpus (74 real meshes, their STEP twins and parser cases, pinned and SHA-checked; not in the repo for licence reasons)
npm test corpus              # import each as the app does and hold it to what it gave
node bench/importfuzz.mjs [parse|prepare|convert|step] [cases]   # fuzz the importers with broken files
DADCAD_KERNEL=occt npm test   # the same tests on another geometry kernel (occt, occtwasm or smlib; see docs/kernel.md)
node bench/run.mjs   # four kernels build the same everyday parts: speed, validity, volumes → bench/results.json
npm run test:smoke   # Playwright: sketch → extrude → fillet → export, on a desktop and a phone (needs a running build)
npm run test:buildvolume  # Playwright: the grid covers the bed, the build-volume box follows the printer's size, desktop + phone (needs a running build)
npm run test:controls  # Playwright, by touch: every tool's controls on the model — each one can be grabbed where it's drawn, none crowd another, and a drag moves its value the way it shows (phone upright and on its side, with Parameters open, and a desktop)
```

The engine tests and the smoke test run in CI on every push (`.github/workflows/tests.yml`); the controls test takes the better part of an hour, so it's run by hand before a release.

The screenshots in this README are made by `node scripts/screenshots.mjs`, which builds the parts shown (the Pi case, the shelf bracket, the bolt and nut, the gears; the imported meshes are those parts exported as STLs) in a running DadCAD and photographs them — `npx playwright install chromium` first, and add a comma-separated list of shot groups to redo just those.

**Repo layout**

```
src/core/       document model, expressions & units, the sketch solver (solve/) and its bridge, profile detection, thread tables
src/kernel/     the modelling engine (feature evaluation, threads, queries), part generators + Web Worker + RPC client;
                geom/ is the kernel interface and its backends (WASMLib, the app's, with its STEP reader; OpenCascade 7
                and 8 and smlibwasm, for the tests and the benchmark)
src/sketcher/   the touch-first sketcher and its editing operations (fillet, offset, mirror, pattern, project)
src/view/       Three.js viewport, picking, view cube, section caps, print analysis
src/ui/         feature definitions & forms, icons, DOM helpers
src/storage/    IndexedDB + server sync
src/io/         STL / 3MF writers (colour groups, slicer paint), 3MF reader, DXF / SVG reader and writer
tests/          engine tests (npm test), the Playwright smoke test and the touch test of every control on the model
server/         zero-dependency Node server + build-time pre-compression
unraid/         Unraid container template
.github/        CI: builds the image (amd64 + arm64) and publishes to GHCR
```

---

## Honest limitations

- **The Print check goes by rules of thumb**, for ordinary plastic on an ordinary printer ([the list](docs/printing.md)). It counts lines as wide as the nozzle (slicers draw a 0.4 mm nozzle's line 0.42–0.45 mm wide), and *Strength* says which way is stronger, not how much it holds. A section's area on a round part reads up to about 0.3% under.
- **Edge/face references are geometric, not topological.** Big upstream changes can make a fillet or shell lose its selection; DadCAD warns you and you re-pick.
- **Threads are heavy geometry.** An M8 bolt's thread builds in a few hundredths of a second on a laptop and exports in under half a second, but a long fine thread's STL can be large. They're cached, so it only happens when something upstream changes.
- **Linked projections match by position and type.** If an upstream change turns the edge you projected into a different kind of curve (or removes it), the link is marked broken rather than guessed — re-project it.
- **Sketch offsets and patterns aren't linked to a single driving value.** Offsets stay parallel/concentric/tangent to the original and pattern copies keep their shape, but changing the original's size doesn't resize the copies' spacing.
- **Diamond knurls and herringbone gears take a second or so** to compute (they're cached like threads).
- **A few shapes can't be made.** Each result is measured before you get it, and what DadCAD's kernel can't do cleanly is refused with a reason: about one cut or join in a thousand on random parts (where round faces only just touch), a round over a ball's very top, a two-distance chamfer whose edge ends against another at a sharp corner. A nudge of a hundredth of a millimetre, or another order of steps, usually does it. Shelling a curved part (a filleted box) takes about three times as long as it did on OpenCascade, and a body with Split Face lines is rebuilt each time the part opens rather than kept.
- **STEP import reads what CAD programs usually write** — in millimetres or inches; planes, cylinders, cones, balls, tori, turned, pushed, offset and B-spline surfaces, solids with hollows, assemblies. Faces are joined the way the file says they meet, up to 0.05 mm apart, and small flat holes are filled; a file that still has gaps comes in with a warning. A file using anything else is refused, naming what it couldn't read.
- **Some older mesh imports won't open.** A part rebuilt from an organic mesh before v0.17 (smooth patches sewn to flat facets) was held together by OpenCascade, which is gone; its step says it can't be opened (v0.16 couldn't open it either): its smooth patches and the facets beside them don't share edges. Import the mesh again to rebuild it.
- **Not every drag is quick.** Cuts, joins, holes, patterns, Combine and text show a quick preview while you drag; fillets, chamfers, shells, drafts, threads and knurls still rebuild exactly at every step. Text still has to build its letters (about half the time on a long line), and a plate with hundreds of holes previews in a few tenths of a second rather than instantly.
- **Assemblies are "bodies + components"**, not jointed mechanisms.
- **The phone apps are new** (v0.30). They were used by touch on a simulated iPhone, iPad and Android phone before going out, not on many real ones yet. They model as fast as the phone's browser does, no faster, and an iPhone draws them at 60 frames a second. A part can need more memory than a phone has: it then opens without the step that was too much, and says which. On iPhone and iPad you sideload them: they aren't in the App Store.
- **Lining up while moving needs a whole body to move.** Move and a new shape line up by their own corners and centers; a shape joined into (or cut from) a body moves with it, so it lines up only by its middle. Turning doesn't snap to other bodies yet.
- **Ellipses are drawn with very close curves, not exact ones.** Eight smooth pieces to a whole ellipse, within a few millionths of its size of the true curve (well under a micron on anything you'd print). Dimension an ellipse by its two dashed axis lines; it can't be tangent to a line or circle yet, and Trim removes a whole ellipse rather than a piece of it (draw a part ellipse instead). Break works on lines and arcs only (Trim cuts circles too).
- **Snaps to the part aren't links.** A point snapped to a hole's centre or an edge behind the sketch lands exactly there, but doesn't follow if an earlier step moves the hole — *Project* the edge first for geometry that follows the model. A round face seen at a slant gives its edges and their middles, not an outline or a centre line.
- **A trackpad needs telling.** The browser doesn't say whether a scroll came from a trackpad or a mouse, so a two-finger scroll zooms like a wheel until *Settings → Display → Trackpad* is on — and then a mouse wheel slides the view too (Ctrl + wheel still zooms).
- **No Tangent to a spline yet.** Points stay on a spline (the solver knows the curve and where along it each point sits), but a line can't be kept touching one smoothly.
- **An imported mesh comes back as a solid more often than as sketches.** Of 74 printer, robot and bracket parts from the web (v0.28), 22 come back as sketches, 51 as solids (most with their rounds, bevels and holes as steps) and one as a mesh. Where there's a STEP file, that's always the better import. What to expect of a mesh:
  - *Comes back as steps:* rounds and bevels of one size, holes that open onto flat faces, ISO-style threads, flat-floored pockets and slots. Gear teeth, knurls, raised lettering and rounds whose size changes along the edge stay part of the solid. Equal holes in a row, grid or ring are one hole and a count; other repeated features are one step with every position, and a symmetric part is a whole sketch, not half of one and a Mirror.
  - *Comes back as sketches:* layers pushed one way, a turned part, or a main body with pieces pushed or turned along other directions (up to three pieces that aren't come in as solids beside them). A round that won't come off — it has rounded a face away altogether, or runs the length of the part in a few facets — keeps the base one rebuilt solid with its steps on it.
  - *Stays facets:* a sculpted area too big for a few smooth patches, rounds that aren't circular in section, and here and there a face where the rebuilt part wouldn't close. *Stays a mesh:* a heavily sculpted or scanned model.
  - *How exact:* on a coarsely cut mesh sizes are rounded within a hundredth or two of a millimetre, a thread is DadCAD's own profile and can be a little off the file's, and a part saved under half a degree off square comes in trued (turned by that hair). Where fillets meet, the corner is rounded DadCAD's way.
  - *How long:* a few seconds for most (half of the 74 in under 8.5 s on a laptop, the slowest in 101 s), and several times that on a phone.
  - *Make this a step* works on solids made of flat and round faces, and finds what the import itself would: a round the import couldn't find isn't found by tapping it either.
- **OpenSCAD files:** `include` / `use` libraries aren't supported yet, nor `minkowski()` of shapes that are neither round (a sphere, an upright cylinder) nor convex; `text()` always uses DadCAD's font; a 3D `hull()` of round things that aren't upright prisms is faceted (finely); `$fa` / `$fs` are ignored (circles are made truly round), and a shape skewed by its transforms (a non-uniform scale after a rotation) is refused.
- **Lens correction needs the paper.** The photo underlay measures the lens's bulge from the sheet's straight edges, so a photo with only a ruler in it is straightened for scale but not for lens bulge.
- **The sketch solver finds the nearest answer, not every answer.** When the only way a constraint can hold is the mirror image of part of the sketch (circles touching inside instead of outside, an angle that needs a line flipped over), it stays on the side the sketch is on and says it can't; drag the part over first. Whether circles touch inside or outside is picked from how they sit when you add Tangent. And now and then (about 1 refusal in 30 in testing) it can't tell which constraints are to blame and only says it couldn't solve it.
- **Two devices' changes aren't merged.** When the same part was changed on two devices before either reached the server, DadCAD asks which to keep, or keeps both side by side — it doesn't combine their steps. Copies saved by a version before v0.23.1 don't say which version they came from, so the first sync of one goes by its date.

## Roadmap

What's next, what's been deliberately put off (and why), and what has shipped: see **[ROADMAP.md](ROADMAP.md)**.

---

## Credits & licenses

DadCAD is released under the **MIT License** (see [LICENSE](LICENSE)). It stands on the shoulders of:

- [SMLib](https://github.com/NVIDIA-Omniverse/usd-brep) (NVIDIA's usd-brep) — Apache-2.0, built to WebAssembly as [WASMLib](https://github.com/au12/WASMLib) — Apache-2.0
- [opentype.js](https://opentype.js.org/) — MIT (the text tool's font)
- [three.js](https://threejs.org/) — MIT
- [Manifold](https://github.com/elalish/manifold) — Apache-2.0
- [idb-keyval](https://github.com/jakearchibald/idb-keyval) — Apache-2.0 · [fflate](https://github.com/101arrowz/fflate) — MIT · [Clipper](https://github.com/junmer/clipper-lib) (Angus Johnson, JS port by Timo) — Boost Software License 1.0
- [Geist and Geist Mono](https://vercel.com/font) — SIL OFL 1.1 · Roboto (text tool) — OFL/Apache-2.0

SMLib and SM_API: Copyright (c) 2020-2026 NVIDIA CORPORATION & AFFILIATES, Apache-2.0; WASMLib: Copyright (c) 2026 Adam Underkofler and WASMLib contributors, Apache-2.0 — its [NOTICE](https://github.com/au12/WASMLib/blob/main/NOTICE) lists what it changed in SMLib, for speed and to put right what came out wrong. Nothing in the app is LGPL or GPL. (The tests and the benchmark also use OpenCascade — via replicad and occt-wasm, LGPL-2.1 — and smlibwasm, to compare kernels, and FreeCAD's planegcs, LGPL, to check DadCAD's own sketch solver; none of them is in the app.)

<p align="center"><i>Built during nap times. Tested by a toddler who presses every button.</i></p>
