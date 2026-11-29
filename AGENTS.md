# AGENTS.md — working on DadCAD

Read this before changing anything. It records how Adam (the owner) wants DadCAD built, what has been tried and
rejected, and what serves the end goal. It is a living file: when Adam makes a new call, reverses an old one, or
a lesson is learned the hard way, update the relevant section in the same commit (see
[Keeping this file current](#keeping-this-file-current)).

---

## 1. The one goal

> **Anyone — a parent with a toddler in one arm — gets from an idea to a physical 3D print as fast as possible,
> on whatever device is closest.**

Every decision is judged against that sentence. In practice:

- **Fast to a printable part beats feature count.** A spacer, hook, knob or battery door should take a minute,
  not a session.
- **Easy, but genuinely powerful.** Fusion / SolidWorks-class core (sketch + constraints, extrude, revolve,
  fillet/chamfer, shell, holes, real metric/imperial threads, patterns, measure/section, bodies) — none of the
  bloat.
- **Made for FDM printing.** Prefer features a slicer can't fix after the fact (fits, tolerances, orientation,
  thin walls, supports, embedded hardware).
- **Touch-first, with a strong desktop UI.** Phone and tablet must be first-class, but Adam uses it *most on
  desktop* — never trade away desktop speed (keyboard entry, Alt-to-skip-snap, shortcuts) for touch.
- **Yours and offline.** One self-hosted Docker container + PWA, everything cached on the device, plain-JSON
  projects, no account, no subscription, no telemetry.
- **Shareable.** It's public on GitHub and meant for other people; the README has to sell it and teach it.

**Deliberately out of scope:** rendering, simulation / stress analysis, CAM, sheet metal, 2D drawings, cloud
collaboration, jointed/kinematic assemblies. Don't add them, and push back if a feature drifts that way.

---

## 2. How to work with Adam

- **Be direct.** Ranked recommendations and frank assessments, not hedged overviews. If something is a bad idea
  or a feature didn't work, say so plainly and say what you'd do instead.
- **Iterative and hands-on.** He tries things on his phone and desktop and comes back with precise, small
  corrections (a ring radius 18 → 16, a stroke 2.25 → 1.5). Expect a run of follow-ups after a release; make
  each one exactly, without re-litigating the rest.
- **Don't wait for CI after every push.** Push and move on; he'll say if a build fails.
- **Do it, don't ask to do it** — for clear, reversible work, start. **Ask first** (with options) for anything
  that changes the look and feel of the whole app, removes something people already use, or is a big direction
  call. See §8 for decisions that are explicitly his.
- **For visual choices, show options.** Logo, icon style and control shapes were all chosen from a few rendered
  alternatives. When the question is "what should this look like", render 2–4 variants and let him pick.
- **Ship whole, then polish.** A finished, tested, documented feature in a release beats a half-built one behind
  a flag.

---

## 3. UX rules (settled — don't regress these)

### Navigation and the view
- **Vertical orbit is "grab and tilt":** dragging up moves the near edge up, like tilting the object in your
  hand. Orbit goes round what you grab ("Object Oriented", the default); "classic" round the view centre is a
  setting.
- **The view is a turntable** (`src/view/turntable.ts`: which way round, how high, and a roll that an orbit takes out
  as it goes; v0.25): Z stays up from every view, straight overhead and underneath are reached and never passed, and
  looking straight down "which way round" is read from what's up on screen — so Top turns like any other view. Don't
  go back to turning about the camera's own up and right (v0.24: Top rolled onto its side and could end upside down).
  **A slide and a pinch hold what was grabbed:** the pan's scale is taken at the depth of what's under the pointer
  when it starts (`depthAt`), a pinch zooms about and slides with the point the fingers started on, and re-bases when
  the fingers change. Shift + middle turns the view. **Settings → Trackpad** (Adam's call, v0.25.1: a switch, not a
  guess — the browser doesn't say which device scrolled): on, a two-finger scroll slides the view at the depth under
  the pointer (`slideBy`) and Ctrl + wheel (a pinch) zooms; off, a scroll zooms. `tests/turntable.test.ts` and
  `tests/nav.mjs` check it.
- **Panels make room; they don't hide the part.** When a menu, panel, keypad, Parameters or the banner opens (or
  the window or phone changes shape), the model slides into the uncovered space. If what you're looking at (the
  tool's work, the sketch, else the model) was all in view and no longer fits, the view backs off **just enough**,
  and goes back to exactly how it was when the panel closes — unless you've moved it since. Zoomed in on a detail
  (it wasn't all in view anyway), the zoom never changes. Adam's call, v0.19.1 (replacing "the camera must never
  rescale the part", which left parts under panels). `tests/viewfit.mjs` checks it.
- **View cube:** tap a face, edge or corner for that view; press and drag it (mouse or finger) to turn the view
  round its middle, the cube moving with the pointer like the model does, 3.4× as far per pixel (it's small). A press
  that moves under 4 px (mouse) / 9 px (touch) is still a tap.
- **Automatic framing: less is more** (`frameWork`, `viewAfterTool`, `keepLookInView` in `src/app.ts`; `slideShot` /
  `leastShot` in the viewport). Tools frame what they work on; don't fight a well-placed view; back off once the user
  navigates; never move the camera under a finger. While a tool is open the view follows its work **both ways**: grown
  or moved out of sight, it slides back in (backing off only if it no longer fits); shrunk below a fifth of the view,
  it zooms back in — no waiting for Confirm. In between, it stays put. Prefer a slide at the same zoom to a zoom.
  **On a phone, with a tool open, the column of view buttons down the right counts as a panel** (`updateInsets`; Adam's
  call, v0.25.1): a fillet's tag landed under it, where a tap hit Fit or Home. `tests/viewfit.mjs` checks it.
- **Confirm never Fits all.** What was just made is likely what's worked on next: back to the view from before the
  tool if it shows the new work whole and at a workable size, else stay on the work as the tool left it. Cancel
  restores the previous view. Undo / redo / the timeline slider move only if the model left the view or shrank to a
  speck, and then by the least move.
- **The floor grid is the printer's bed** (Settings → Printer & bed), centred on the origin, its edge drawn whole; only
  the squares follow the part's size. The **build-volume button** sits under Home: a lightly shaded box the size of the
  printer's whole space, only its far walls tinted (`side: BackSide`) so it never veils the part, in `helpers` (never
  picked, framed or in product shots), hidden with the grid in sketches, remembered per device. Adam's call, v0.22.1.
  `tests/buildvolume.mjs` checks it.
- **Back steps back, it doesn't leave** (`src/ui/back.ts`, `App.backStep`; v0.23): one spare history entry on top; Back
  closes the keypad, the command search, then a menu / modal / tray / browser / a tool's help, a phone's sketch menu, a
  tool's Parameters or Selections (the tool and its picks stay), then the tool (a sketch's `stepBack`, as Esc), then
  the sketch (asking first when it has changes), then the model selection; only with nothing open does it leave
  DadCAD. A new panel or mode that can be open must be closed by `backStep` (the search wasn't, and Back left DadCAD
  from it until v0.23.1). `tests/back.mjs` checks it.
- **The screen stays awake** (`src/ui/wakelock.ts`, by reason) while the keypad is open, an import runs, or a build takes
  over 2 s — never otherwise.
- The timeline starts **hidden** on a fresh device (the history-clock button shows it; the choice is remembered
  per device). README screenshots still show it.
- **Timeline tap-away:** with the slider at the end, a tap or click anywhere outside the timeline hides it (the tap
  still does its job; a drag that orbits doesn't count). Rolled back, only the timeline button hides it, so the
  rollback state can't vanish under a stray tap (Adam's call, v0.17.6). `tests/timeline.mjs` checks it.

### Controls (modeled on Shapr3D)
- Tool name and **Confirm (✓)** in the top bar; on-model move/rotate gizmo; every size has an on-model arrow/
  ring/band you can drag, and a tag you can tap to type an exact value.
- **Custom number keypad instead of the phone's keyboard.** On phones and tablets, **never auto-focus a text
  box** — it pops the system keyboard over the model. Desktop may auto-focus.
- The keypad's value box says which value is being typed (W, H…); ✓ is two keys tall; Next (⇥ / Tab) sits
  above it.
- On-model controls are shaped like what they change and must never crowd one another (the `test:controls`
  suite checks this).

### Sketching
- **Tool layout (v0.20.0, Adam's picks from the mockups).** Each shape is a family of variants (`src/ui/sketchtools.ts`);
  a family starts the variant **used last** (per device), else the first in its list. **Desktop:** one bottom row —
  Select, the shape families as split buttons (click: last-used; corner ▾ or right-click: the list), Point · Constrain,
  Dimension, Trim (Extend, Break), Fillet (Chamfer), Offset, Mirror, Pattern, Project · **Photo before More**; the
  switches sit by Finish. Desktop tools stay on until another is picked. **Phone:** five dock buttons — Constrain,
  Dimension, Draw, Modify, More — whose trays work like Create's; only Draw has a second level (family tile → starts
  its last-used variant and shows the others); Constrain (13 in rows of 5, Adam's call after v0.25.1; labels sized to fit whole words on a 320 px phone) and Modify are flat; More has the switches first, then
  Photo and DXF / SVG. **Select is the resting state, with no button: every tool goes back to Select when it finishes**
  (phone layout; `Sketcher.toolDone`); **long-press** a tool keeps it on until ✕. ✕ is grey with a tool on (puts it
  down), red in Select (leaves the sketch).
- New shape variants go in `src/sketcher/shapes.ts`, built from ordinary entities and constraints (no new entity kinds
  unless the geometry needs one, as the ellipse did), with a case in `tests/sketchshapes.test.ts`.
- A shape starts with a **press-drag for the first point** (live coordinates + snapping). After the last click
  the size box stays focused (desktop only), and the shape finishes on **Enter / ✓**.
- **Double-click / double-tap in Select opens a size** (`openDimensionOf`): a line, circle or arc opens its dimension on
  the keypad (a line also by one between its two ends — a rectangle side), else its size as drawn, which becomes a
  dimension. Same thing twice, inside 400 ms (mouse) / 450 ms (touch); `tests/sketchdbl.mjs` checks it. **Time a
  gesture by its events' own `timeStamp`, never by when it's handled** (`performance.now()` in the handler): a busy
  moment after the first tap turned quick double taps into two single ones on slow phones until v0.23.2. And **the view
  holds still while a second tap may come** (`tapHold` in the viewport: a panel's make-room glide waits 400 / 450 ms
  after a tap on the view): the bar showing what's picked grows with the first tap, and its glide moved the line from
  under the second until v0.23.2.
- **Snapping** is on globally with a switch per target (Settings → Snapping). What's snapped is kept as
  constraints; a suggested constraint that would clash is dropped, not forced.
- **Momentary snap override:** Alt / Ctrl / ⌘ on desktop; on touch, the **hold-to-disable Snap button** (small
  "Snap" with a no-sign over it, lit only while held, back to idle on release). No haptic buzz.
- **Overlapping snaps:** Tab steps through them on desktop; on touch, holding the finger still steps through them
  (the tag says "1 of 3 — hold still to switch"). A corner where lines meet is one snap, not an extra "intersection".
- **Magnifier on touch** (Settings switch, on by default): beside/above the finger while placing or dragging a point,
  never over the snap tag. The photo tool keeps its own magnifier.
- **Moving lines things up:** Move's (and placed shapes') arrows line up with other bodies' corners, centres and edge
  middles, with a dashed guide and a tag under the arrows (`src/view/movesnap.ts`). Alt / Ctrl / ⌘ moves freely.
- **A sketch snaps to the part behind it, as it was at that step** (`src/sketcher/modelsnap.ts`, `App.sketchBodies`;
  v0.25): the bodies of the rolled-back build, less any hidden — never the finished part. Every edge is projected
  through the plane: straight ones as exact lines (a rim seen edge-on is a line), round ones seen square-on as exact
  circles or arcs, the rest as polylines; round faces give *Hole center* / *Circle center* end-on and a centre line and
  an outline side-on (fitted from the mesh's normals, only when the face is seen square or side-on: nothing is made up
  for a face seen askew). Coordinates are rounded to 1e-5 (the mesh is float32) and each spot is listed once.
  `tests/modelsnap.test.ts` and `tests/sketchsnap.mjs` check it.
- **What's picked first stays** (`keepFor`, `settleKeeping` in the sketcher; `Keep` in `core/solver.ts`; v0.25): a
  constraint between two things leaves the first where it is and brings the other to it, the size it was (Equal: the
  second changes size where it is; a point put on a line goes to the line). Tried with the first held hard, then as
  soft goals, then as before — never refused because of it. `tests/solverkeep.test.ts`, `tests/sketchtools.mjs`.
- **Trim leaves what's left constrained** (`applyTrim` in `sketcher/ops.ts`, a pure function like the other ops): a
  circle between two crossings becomes an arc under the same id; pieces keep level / upright / parallel, an arc its
  centre and radius; the pieces of a line (Trim and Break) stay collinear; cut ends stay on what cut them. Trim's tap looks for entities only (a point under the tap isn't
  what's being trimmed). `tests/sketchtrim.test.ts`.
- **Photo-tracing underlay** is a top-priority, high-use feature. Treat regressions there as serious.

### Modeling
- **Threads auto-pick:** internal on holes, external on shafts.
- Real metric and imperial thread tables, with print clearance.

### Inspect and the print checks
- **Every number an Inspect tool shows is held to a hand-worked answer** (`tests/inspect.test.ts`, `tests/inspect.mjs`; v0.26.1). A new readout gets a case there.
- **A threshold comes from what slicers and printers do, with the source in the CHANGELOG** — and two tools never disagree about the same part. Thin walls called a 0.3 mm gap one that "will close up" while Print-in-place gaps suggested 0.3 mm; Avoid supports said a ball needs nothing while Print Check counted its underside (both until v0.26.1).
- **Thin walls (`src/view/thin.ts`):** a wall or a gap is two faces opposite each other (`OPPOSED`: within about 25°) — a thread's crests and a chamfer's tip are sharp edges, not walls; a measurement is put back on the true surface (`bulge`) and a fiftieth of a line is allowed (`slack`), so a wall of exactly two lines is two lines on a flat plate and on a Ø200 tube; gaps fuse under `gapLimit` (half a line, at least 0.2 mm), not a whole line.
- **Measure says what the part says, not where the taps landed** (`src/core/measure.ts`): ΔX / ΔY / ΔZ run between the closest points the kernel gives (`measure` returns `pa`, `pb`), or between centers for two round things; with neither, they're left out.
- **Areas and volumes in an inch part divide by 645.16 and 16387.064** — never `fmtBare` (a length) with "in²" after it, which read 25.4 times too big in Measure until v0.26.1.
- **What needs support faces down: show it from underneath** (`fromBelow`), as Print Check looks.

### Look
- Monochrome UI with the **marigold** accent; tokens live on `:root` in `src/styles.css` (`--ink`, `--paper`,
  `--marigold`, `--teal`, …) with a dark theme. Use tokens, never hard-coded colours.
- Fonts: **Geist Sans** for UI, **Geist Mono** for values (bundled, offline).
- **Icons: "matte + ink"** — monochrome matte gradient fills with sharp ~1.5 px near-black mitered outlines,
  shaded from **one shared gradient sheet** in the page (no per-icon `<defs>`). New icons must match.
- Logo: the "Sketch to Solid" D (half constrained sketch, half solid part).
- **No whole-app restyles without his sign-off.** The v0.11.0 "Graphite" redesign shipped unasked-for and was
  reverted (only its grayscale icons survived). Propose big visual changes as previews first.

---

## 4. Architecture and constraints

```
browser/PWA: TypeScript UI (no framework) · Three.js viewport · DadCAD's own sketch solver (TypeScript)
             IndexedDB autosave ↔ /api sync
Web Worker:  geometry engine → WASMLib: SMLib (WASM, Apache-2.0)
             Manifold (WASM, Apache-2.0): quick mesh previews while a size is dragged
Mesh import: its own worker, on WASMLib too
Docker:      zero-dependency Node server — static files (pre-compressed) + /api/projects + /data
```

- **All modeling runs on the device.** The server only stores and serves; a Raspberry Pi must be able to host it.
- **No UI framework.** Plain TypeScript + DOM helpers in `src/ui/`. Don't introduce React/Vue/etc.
- **The server stays zero-dependency** (`server/server.mjs`, Node built-ins only).
- **Offline is non-negotiable.** No runtime CDN loads, no network-only features in the core loop. Everything
  the app needs is bundled and cached by the service worker.
- **Watch the bundle.** Every MB is downloaded and cached on phones. New dependencies need a reason; heavy ones
  (WASM, fonts, data tables) need a strong one.
- **MIT licence → no GPL dependencies in the shipped app.** (This is why real OpenSCAD-WASM is deferred.)
- **Kernel interface** (`src/kernel/geom`, design and results in `docs/kernel.md`): the engine talks only to `K` and
  the opaque `Shape` / `Face` / `Edge` handles in `geom/api.ts`; each kernel is a backend behind it. Nothing outside
  `src/kernel/geom/<backend>` imports a kernel library, and nothing the app runs imports the comparison backends
  (`occt`, `occtwasm`, `smlib`): `tests/kernel.test.ts` fails if it does. Mesh import's reconstruction goes through `K`
  too, plus the backend's `facesToBody` for faces given as NURBS (`geom/nurbs.ts`). New engine code goes through `K`;
  what a backend can't do, it refuses with an error naming it (its `unsupported(...)`), never a silent approximation.
- **Kernel:** WASMLib (SMLib built from source, [au12/WASMLib](https://github.com/au12/WASMLib), backend `wasmlib`) is
  the one the app runs and the default everywhere, tests included (Adam's call, November 2026, v0.16.0). **OpenCascade
  left the app in v0.17.0** (Adam wanted it gone; 23 MB of WebAssembly): STEP is read by DadCAD's own reader
  (`geom/wasmlib/step.ts`: assemblies by their placements, offset surfaces, loose files stitched further apart and
  small holes filled), mesh import builds its faces with WASMLib's `brepFromFaces`, and the OpenCascade BRep bodies
  older projects saved are read by `src/io/brep.ts` and turned into STEP as the project opens. Don't bring it back:
  what SMLib can't do is refused (`unsupported(...)`, a plain message in the step) and listed under ROADMAP's Kernel
  improvements. `replicad`, `replicad-opencascadejs`, `occt-wasm` and `@classcad/smlibwasm` are devDependencies, for the
  comparison backends `occt` (OpenCascade 7), `occtwasm` (OpenCascade 8) and `smlib` (smlibwasm) in tests and the
  benchmark: `DADCAD_KERNEL=occt npm test` runs the suite on OpenCascade, and both kernels must pass. Volumes on SMLib are
  integrated to a part in a thousand (`VOL_ACC`): tests compare to that. **The four-way benchmark is the gate:** don't
  switch the default kernel, or land a backend change meant to make one faster, without `node bench/run.mjs` showing
  it (same parts, valid, same volumes; before → after numbers in `docs/kernel.md`). What SMLib lacks is built in
  WASMLib itself (`bind/build.cpp`: the screw sweep, `mergeDisjoint`, `brepBox`, `sweepPath`, `brepFromFaces`), an
  experiment behind a `DADCAD_WASMLIB_*` switch until it's measured;
  what makes SMLib slow, or wrong, is fixed in SMLib's own source, which WASMLib carries in `smlib/` (Adam's call,
  November 2026: commits there, not patch files): each change marked `WASMLib:` in the code and listed with its
  measurement in `smlib/README.md`, `git diff ae7cce2 -- smlib/` showing them all (speed changes: the same shapes,
  volumes within the accuracy asked for; bug fixes: what failed now works and what worked gives the same result, with
  a DadCAD test for the case; upstream's SM_API suite must still pass 127/127). Find a slow call by replaying the real
  call natively under callgrind, not by guessing, and check every replayed call's result (faces, edges, shells,
  volume) is unchanged; find a failing one by replaying it natively built with `-DSM_DEBUG_CODE=1` (SMLib's error
  trace then names each file and line on the way out);
  DadCAD pins WASMLib as a codeload tarball of a pushed commit (`github:` URLs need git, which the Docker build hasn't).
  A measured idea that loses (several tools in one SMLib boolean) stays off and goes in ROADMAP's Deferred.
- **Behave like OpenCascade did.** Users built parts on OpenCascade until v0.15: where a backend's answer differs
  (a fillet on one edge of a smooth chain rounds the whole chain; a sweep keeps the profile where it was drawn and
  mitres corners; a two-distance chamfer in an inside corner adds material), match OpenCascade and test it on both
  kernels (`tests/sweep.test.ts`, `tests/chamfer.test.ts`, the chain cases in `tests/basics.test.ts`). Compare
  WASMLib's volumes tightly when the difference is small (`SmApiBrepComputeVolume(p, 1e-7)`, as `chamfer.test` does):
  its usual 1e-3 can hide a wrong 1 mm chamfer on a big part. Where OpenCascade itself is off (its chamfer round an
  extruded spline is 3.5% short of Pappus), test against the exact answer.
- **Quick previews while dragging** (`src/kernel/fastbool.ts`): mid-drag, a step that adds, cuts or intersects is
  combined on the meshes already drawn, in Manifold; the drag's end asks for the exact build. A preview is only
  ever drawn — never cached, saved, exported, picked or built on (the worker rebuilds exactly before any query).
  Covers `applyOp` booleans, patterns, Combine and text; fillet/shell/draft/thread/knurl rebuild exactly. Don't
  use Manifold's `getMesh(normalIdx)`: it corrupts Manifold's memory on big cuts.
- **The view's mesh isn't the export's** (`Shape.displayMesh` vs `mesh`): on WASMLib, big twisted B-spline faces (a
  thread's flank, long twisted extrusions, lofts) are sampled on a grid by WASMLib's `displayMesh`, because SMLib's
  tessellator folds up to a third of a thread's triangles (dark stripes along every thread, v0.16–v0.17.0). Don't send
  them back through the tessellator for the view. Exports of threaded bodies use the grid too, **sealed**
  (`grid.sealed`: each grid's rim stitched to its neighbours' tessellation points, v0.23), and fall back to `mesh` if the
  result isn't watertight (`watertight` in `engine.ts`); everything else exports `mesh`. Seams aren't drawn as edges
  (`displayEdges` says which they are). `tests/threadview.test.ts` checks threads draw unfolded and on their surface,
  `tests/threadexport.test.ts` that exports are watertight with under 2% folded.
- **Revolve across the axis** (`revolveRegions` in `engine.ts`): kernels only sweep what lies on one side of the axis
  (SMLib quietly makes a broken one-face part otherwise), so the engine cuts the profile at the axis — folded and swept
  once all the way round (or from half a turn for a shape the same on both sides), each side swept and joined part of
  the way. SMLib also sweeps a ring's hollow as a second, filled solid; the backend cuts it out (`hollowed`).
  `tests/revolve.test.ts` checks volumes against the exact ones.
- **Sketch solver:** DadCAD's own, MIT (`src/core/solve`, bridged by `src/core/solver.ts`; design and how to add a
  constraint in `docs/solver.md`). It replaced planegcs (LGPL), which stays only as a devDependency for
  `tests/solver-compare`. Its promises are tested and must hold: every answer checked independently, never solved by
  squashing a line/circle or running off to infinity, everything planegcs solves, clashes named. A change to it runs
  `SOLVER_COMPARE_N=4 npm test solver-compare` before it's merged (it leaves planegcs's known miscounts out of the
  freedom count — `selfReferring` — and compares named clashes as a share of refusals, v0.25.1). A squash can come
  from the links alone (merging x and y shut before any iteration): `solveGroup` checks the start too. A continuation (homotopy) fallback was tried and
  dropped: it never rescued a solve in ~5,000 test solves and doubled the time to report a clash.
- **Threads:** OpenCascade's threaded build was measured (Nov 2026) and gave no faster rebuilds — replicad meshes
  on one thread. Deferred, and moot now SMLib is the kernel; see ROADMAP before re-arguing threads for SMLib.
- **A review says only what Confirm would bring in** (`said` in `src/ui/meshimport.ts`): with *Solid* chosen, the line
  described the steps' solid while the plain one was still being built on a second worker, and Confirm brought the
  mesh (v0.25.0's CI failure). `tests/import.mjs` runs the desktop as a four-core machine, as CI's is, so it takes
  that path.
- **Several devices, one server: never overwrite another device's work** (`src/storage/store.ts`, `server.mjs`; v0.23.1).
  Each copy keeps the server version it was last in step with (its base, `base:<id>` on the device); a save sends it as
  `X-DadCAD-Base`, and the server (one save of a part at a time, both on the device and on the server) refuses one made
  from an older version (`409`, `conflict: true`) — the app then asks
  (*Keep both* / *Use the other one* / *Keep this one*; a part that isn't open keeps both). Decide what changed by
  versions, never by whose clock is ahead. Back in front (`visibilitychange`), a device with nothing new of its own is
  brought up to date (`App.resumed`, `?meta=1`); a page being put away saves at once and flushes its uploads. A save of
  the version the server already has (every rebuild re-saves for the thumbnail) goes up only when its picture is new,
  and a `409` for it isn't a clash. Deleting the open part must not save it on the way out (`newProject(false)`).
  `tests/sync.mjs` and `tests/server.test.ts` check it.
- **What's drawn and redrawn is disposed of** (`src/view/dispose.ts`; v0.25): a group that's cleared and refilled on
  every move (a sketch's lines, a tool's preview, the photo overlay) is an `OwnGroup`, whose `clear()` frees its
  geometry; anything else taken out of the scene for good goes through `disposeObject`. Left to three.js, every redraw
  stayed on the graphics card (993 geometries after a thousand actions, v0.24). **Materials are not disposed** in
  those paths: freeing the last of a kind makes three.js recompile its shader on the next redraw (13 ms a redraw).
  `renderer.info.memory.geometries` is what the random-input run watches.
- **No layout reads in a redraw.** `vp.worldToScreen`, `pixelSize` and `screenSize()` use the size kept at the last
  resize; `el.clientWidth` after adding a label makes the browser lay the page out again, once per label (half of a
  sketch redraw until v0.25). A sketch's labels are remade once a frame when the view moves (`onCamera`), and `pt` /
  `ent` use tables for the length of a redraw (`looked`): don't call them in a loop outside one on a big sketch.
- **`clear(el)` blurs before it empties** (`src/ui/dom.ts`): a focused box's blur commits its value and can redraw the
  element being emptied; removing children one by one then threw half-way (v0.24, a tool half-opened).
- **Pointer capture goes through `capture(el, id)`** (`src/ui/dom.ts`): `setPointerCapture` throws for a pointer the
  browser has already let go of.
- **File pickers go through `pickFile`** (`src/ui/dom.ts`): the input sits in the page while the picker is open (iOS
  can drop a detached one and its file), and an iPhone or iPad gets no extension-only `accept` (iOS greys out every
  file whose type it doesn't know — .stl, .3mf, .step, .dxf); MIME types like `image/*` are fine. Check the file once
  it's picked.
- **Installed on an iPhone, the page runs under the clock and round the notch:** `--safe-t` / `--safe-l` / `--safe-r`
  (from `env(safe-area-inset-*)`) grow the top bar and pad the app; anything new pinned to the top or the sides allows
  for them. `tests/mobile.mjs` emulates the inset.
- **Project files (`.dadcad`) are plain, human-readable JSON.** Old projects must keep opening — when the
  document model changes, migrate on load rather than breaking older files. Printed versions (`prints`, big strings
  shared once in `printBlobs`, `core/prints.ts`) ride along in the file but are never evaluated, undone or snapshotted
  into each other.
- Feature references are geometric (points on geometry, re-matched after edits). When a match is lost, **warn
  and ask the user to re-pick — never silently guess.**
- Big files to know: `src/app.ts` (app shell, ~5.5k lines), `src/kernel/engine.ts` (feature evaluation),
  `src/sketcher/sketcher.ts`, `src/view/viewport.ts`. Prefer adding new modules next to these (as
  `src/sketcher/snapping.ts` was split out) over growing them further.

### Mesh import (mesh → solid)
- The goal is **"it just always works", like magic**: reverse-engineer the steps that most likely made the part
  — sketches, extrusions, revolves, fillets, chamfers, holes, threads — as editable timeline steps. Fall back to
  a solid, and only then to a mesh, for genuinely organic/sculpted regions.
- **Every rebuilt candidate is checked** (surface against surface) and must give back the same solid before it's
  used; otherwise fall back. Never ship a reconstruction that skips its check.
- **A couple of percent error is fine** (e.g. thread volume). **Faster / lighter beats exact** — it has to run on
  a phone.
- **Rebuilt faces must meet edge to edge.** WASMLib's stitch, unlike OpenCascade's sewing, doesn't split an edge to
  meet another or drop a sliver: faces get the same edge curve split at the same points (`brep.ts`), and regions
  thinner than the tolerance are merged into a neighbour before building (`mergeSlivers`) — one sliver face stops
  the whole shell closing.
- **Rounds that meet come out together** (`features.ts`): the scraps where they meet (a ball corner, or SolidWorks'
  cluster of torus and cone bits) are corners that go with them, and a round that runs along another blend (a top-edge
  round carried on round an inside-corner fillet) comes out in the same pass, its points sent to where the faces
  under both meet; the steps put the deeper one back last (`blendLevels`). Only the points on the faces that stay
  matter: a point with nothing but removed faces round it gets no target. Seams are zipped only onto points that lie
  on the face (a long straight edge across a flat face isn't a curve's chord), and a support face whose facets would
  fold over says which point went wrong.
- **Check the steps on the solid the timeline will read.** The import step keeps its solid as STEP and the app reads
  it back; validation does the same (no in-memory shortcut), because what reading changes matters — a ball's seam
  turned by the reader made SMLib's fillet round it fail in the app while it went on during import (v0.17.8). The
  STEP reader keeps each surface's frame as the file gives it.
- **Check the surface, not just the volume** (`offMesh` in `pipeline.ts`, `deviation.ts`): the mesh's corners lie on the
  part's true surface, so the built part (finely meshed by angle — a small face meshed coarsely is only its edges) is
  measured against them. What's off is fixed where it is (`offCauses`): a step there stays in the solid, a kept face
  there is rebuilt from its facets; corners where fillets meet get a fifth of the fillet's size. A fix never makes it
  worse: if the next round won't build or a step fails, the last round that checked out is the result (`good`). The
  surface check runs **whether or not the volume held** (a volume that's off is traced to its features, not answered by
  dropping every step), and rounds of one kind joined smoothly to a round made facets go with it in the same round —
  they'd go off one per build otherwise (v0.21).
- **Volumes and areas come from triangles** (`measure.ts`): the built part is meshed for the surface check anyway, and
  its signed volume is closer to the mesh than SMLib's integral, in milliseconds. Comparing two built solids, mesh both
  at the same tolerance (`facetSlack` allows for their meshing apart). Don't bring kernel `volume()` back into the
  import's checks.
- **How hard it tries is counted, never timed** (Adam's goal: the same part on a phone as a desktop): build-and-checks
  (`SURFACE_CHECKS`, `SPLIT_CHECKS`…), triangles fitted in segmenting (`budget`), patch work (`patchWork`).
  `tests/meshmagic.test.ts` fails if a `Date.now()` cut-off comes back.
- **The import is in the main view, and never makes you wait** (`src/ui/meshimport.ts`, mode `"import"`; v0.21): the mesh
  on screen at once, faces colouring in (`onRoles`), the plain solid checked and offered first (`onSolid`), then the
  steps. Confirm brings in the best checked so far; what's still being worked out is offered later as a swap — one undo,
  only if nothing has been built on the import (`swapFeatures`). Its worker keeps a session per file (`session.ts`: read
  once, faces once per tolerance, results remembered), and finished results are kept on the device by fingerprint
  (`client.ts`). A new option must be part of `optionsKey`.
- **Nothing goes into the part before you say so** (`src/ui/meshimport.ts`): the mesh shaded by each triangle's part
  (`report.view`: steps / faces / facets, each step's triangles, the corners off the mesh and how far), the tolerance
  (`tolerance` option, Auto = `autoTolerance`), steps / plain solid (`features: false`) / mesh, and any step left in the
  solid (`exclude`, from the result's `stepKeys`). Adam's call, November 2026,
  instead of bringing Unfacet in as a plugin (its STEP of the storage unit was 10,269 flat facets out of 10,298 faces,
  written by OpenCascade).
- **Recovered sketches are fully defined, in round numbers** (`src/core/define.ts`, `defineTree` in `rebuild.ts`): inferred
  constraints, then dimensions picked greedily by what drops the degrees of freedom, sizes rounded within the mesh's
  slack; the sketches of one frame share one origin shift and one snap, or a union of rounded layers stops lining up.
  The solver confirms dof 0 and that nothing moved more than the slack, and the tree is built and checked again
  defined; if it doesn't hold, the sketch comes in as drawn. `core/define.ts` is the workings *Finish defining* will use.
- **Repeats are counts** (`core/holepattern.ts`, v0.23): a hole group that's a row, a grid square to its plane or a ring
  (`findPattern`, within the slack) is one placed hole and a Repeat; the plane's x is turned along the holes' spacing to
  make a grid square to it. A hole on its side with a pointed or flat-topped roof (`teardropRoof` in `features.ts`) is a
  round hole and a Teardrop step after it.
- **Holes are read for what they're for** (`intent.ts`): matched to the Hole tool's presets (`core/fasteners`, ISO 273
  clearances, `ISO` heads in `core/library`) only when the measurement is within a few hundredths of the preset and its
  fit, and a depth that suits it; sizes chosen so the engine makes exactly what was measured (a preset plus a fit, or
  the measured size). A hex pocket over a hole is a nut trap found by the hole finder (`hexPocket` in `features.ts`);
  the hole plane's x runs along a flat, as the Hole tool draws the hexagon. Never round a press fit away (a 608 seat is
  22.1, not 22): carried sizes round within half the matching slack only.
- **Stand it square** (`square.ts`): offered from the flat faces found (the biggest direction to its nearest axis,
  up when it's a near thing; the biggest square to it to the next). The turn is an option (`square`, part of
  `optionsKey` and the session's faces key), applied to the read mesh — never to the file's bytes.
- **Rounds the fitter missed** (`segment.ts`, `features.ts`, v0.23): narrow strips between two big planes that fit a
  cylinder tangent to both are one strip fillet (`stripFillets`, up to `STRIP_FACES` faces); a round that eases into its
  faces is the best circular fillet within a slack (`easingRounds`; the slack widens its corners' allowance). A round
  runs *along* its supports or *round* them (`runsAlong`) — chains are only rounds that don't run along. The fold check
  lets a round's points move onto planes through the target unless a base build left gaps: then it's run again strict
  (`strictFolds`). Rounds tried one by one are put back together after they pass, if they still pass (one more check).
- **The plain solid is built beside the steps** (`client.ts`, v0.23): with two or more workers it's its own job
  (`plainElsewhere`), so it's offered as soon as it's ready, not after the first round of steps.
- **Make this a step** (`makestep.ts`, `only` in `pipeline.ts`): the solid's own mesh with its faces as the kernel has them
  (`KnownFaces` in `convert.ts`: exact surfaces when the triangles lie on them, else fitted by kind), the feature under
  the tap (a round with the same-size rounds it runs into) and nothing else, at most two build-and-checks, no tree.
  Refused when the solid has freeform faces (it would rebuild them from the mesh). The app puts it in only if nothing
  built after the import breaks; else it's undone.
- **Part of a tree beats none** (`mainAndPieces` in `rebuild.ts`): a leftover piece that isn't a sketch pushed or turned
  comes in as its own import step (STEP) and a Combine, at most three, while the sketches make half the part; with
  freeform faces only the two directions most of the part runs along are tried (each costs booleans and a STEP).
- **Turned parts go the turned way** (`turned.ts`): a mesh that's the same all the way round one axis is cut through
  the axis and drawn as one sketch (lines, arcs, splines), revolved, with its threads as steps — tried before the
  face-by-face rebuild, checked the same way. Threads the finder misses are found as the outline's zigzag; the hand from
  how it moves in a second cut. Don't send turned shapes through patches: a smooth band all the way round is the case
  patches can't close.
- **Pieces stacked, not joined, are joined first** (`join.ts`, v0.24): closed pieces whose boxes meet are unioned in
  Manifold on the welded mesh, before anything is repaired or found (`readJoined`: the session's one read, and
  `meshToSolid`); a piece wholly inside another stays a hollow (depth by Manifold intersection). Manifold is loaded only
  when a file has such pieces (the import worker sets its .wasm URL). Where the mesh join can't be made, solids from
  overlapping pieces are fused in the B-rep (`joinTouching`, brep.ts). A test comparing with the mesh's volume uses
  `prepareJoined`, not `prepare`.
- **WASMLib's compound holds its members, it doesn't copy them** (OpenCascade's copied): never delete a shape that went
  into one. brep.ts did, and from v0.17 to v0.23 every file of more than one piece came back as an empty solid. Nothing
  ships unchecked: `buildBase` refuses a shape with no faces, and the last-resort plain solid is validated.
- **Auto can loosen to the mesh's own facets** (`looserTolerance` / `facetted`, convert.ts, v0.24): when the size-based
  tolerance leaves six faces and 2% of the area as facets of curves (flats of ≤ 4 triangles meeting at 1–25°), the
  mesh's sag is tried (at least twice the tolerance, at most max(0.01, size × 1e-4)) and kept only if clearly better
  (≤ 80% of the faces, half the facets, no less recognised). The six fixtures must give exactly what they did.
- **A sheet of no thickness is no surface** (`doubledBack`, pipeline.ts): mesh corners where two sheets lie on each
  other facing apart (a crack left inside, a flap outside) don't count as the part missing the mesh.
- **A turned profile follows the corners** (`cut`, turned.ts): where a cut edge runs round the axis (ends < 0.5 rad
  apart, both off it), its point is taken between its ends' distances from the axis, not on the chord — the corners lie
  on the round face, the flat sides inside it. Zero-width spikes are dropped (`despike`).
- **An STL's units, as the slicers guess them** (`meshUnitChoices`, ui/units.ts, v0.24): millimetres unless it would
  hold less than a 2 mm cube (8 mm³, Bambu Studio's and OrcaSlicer's rule: then inches), metres under 1 unit across.
  "Under 8 mm across is inches" read a 5 mm watch pusher as a 127 mm part.
- **A taper is sized by its ends** (define.ts): a slanted line at an odd angle whose length as drawn isn't within a
  quarter of the slack of round gets its length and angle last, after the corners' places. Anything else is sized as
  before — steps after a sketch find their edges to about 0.001 mm, so a define change that moves an edge 0.002 mm
  broke bracket1.5's tree while every check of the sketch itself passed. Run the fixtures after touching define.ts.
- **A face is what it is, whoever made it.** SMLib calls every face a revolve sweeps a surface of revolution; the
  backend reports the cylinders, cones and balls among them as such (`BFace.turned`, from their edges: SMLib won't
  evaluate points on them). Tools that need a round face must work after a revolve.
- **Never ask SMLib for a volume just to sanity-check a result.** It integrates slowly — 2 s on a 250-face imported
  solid, against 0.1 s for the fillet itself. Use `hasMaterial()` (topology only), and read a body's own `volume()`
  only where the number matters (not `Engine.properties`, which works out area and centre of mass too). Check engines
  set `meshes = false` (nothing to draw).
- **The import never finishes on a result it hasn't read back** (`pipeline.ts`, v0.26): a solid whose STEP the timeline
  can't read (`unreadable`) falls back to the last good round, then the plain solid, then the mesh with the reason. The
  import step carries the tolerance its solid was stitched at (`ImportFeature.tol`, `stitchTol`), and the STEP reader
  reads it back at that; a B-spline edge whose ends sit a hair off its corners has its end control points put on them
  (`snapped` in `step.ts`). STEP lengths come from the file's unit context (`lengthScale`: inches are a
  CONVERSION_BASED_UNIT, 25.4 × its base).
- **T-junctions are split before gaps are closed** (`fixTJunctions`, repair.ts): filling them skins the crack twice. Its
  tolerance is bounded by the edge length and its splits by the open corners, so a garbled file can't blow it up. Never
  spread a big array into `push` (`F.push(...a)`): it overflowed the stack on a fuzzed file.
- **A round face whose rims aren't level is built with a seam** (`seamCorners`, brep.ts) placed clear of the rims'
  corners, as one loop; a section for a pushed-up part is centred on the part, not the origin (`section` in rebuild.ts).
- **Readers drop what's broken and keep the rest; parsers are linear.** A non-finite corner loses its triangle (counted
  in `skipped`, said in the review); a damaged file is refused with a reason (`StepUnsupported` for STEP, never a
  TypeError); the 3MF XML scan is one pass (`parseXml`: it was quadratic, 85 s on a damaged 2 MB model).
- **Bodies that share a wall are joined** (`pairRound` in join.ts, v0.26.2): CAD exports write each body closed, the wall
  two share drawn once for each, back to back. Round an edge four (or six…) triangles meet on, each triangle goes with
  its neighbour on its solid's side (a → b with the one before it by angle; back-to-back faces a → b first). Following
  only edges two triangles share left scraps, joined nothing, and built the import from the one clean piece.
- **Stray facets go first** (`dropFlaps` in repair.ts, called in `readMesh`): a triangle is dropped only when every edge of
  it is open or crowded — never one with an ordinary edge, which is part of a surface.
- **A sliver goes to a surface it lies on** (`absorbSlivers` in segment.ts): to a neighbour whose surface its corners lie
  on within what the builder lets a corner move (max(10 × tol, 0.05)), else it stays a face of its own (a plane when
  flat). Merged by shared edges alone, a strip of floor went into a round 0.2 mm away and no corner there could build.
- **Caps and walls by their lean, not a fixed angle** (`isCap` / `isWall` / `isAlong` in rebuild.ts, `SLACK` = 2 × tol):
  a face counts along a direction when its lean moves it less than that across its own size. A single leaning face is
  always a cap seen from its own normal, so a test of this needs a part that only works one way (a hole through it).
- **Openings of the same span are one sketch and one cut** (`extrudeTree`): a plate's 48 slots were 48 sketches. And
  `defineSketch` drops a dimension that moves only pinned points without working it out.
- **A body the STEP writer would turn to B-splines is turned first** (`stepText` in wasmlib/index.ts): one with a face or edge
  of a kind the writer can't write as it is (`STEP_FACES` / `STEP_EDGES`: a turned surface, SMLib's torus) is copied and
  turned before `stepWrite` — what the writer does itself, the same text; left to it, the FDM test part's solid never came
  back in WebAssembly (natively it did; cause not found, ROADMAP's kernel list). Everything else goes straight to the
  writer: turning a box would lose its exact planes in an export (`tests/step.test.ts` caught that).
- **The app, the tests and the benchmark read an STL or OBJ in the same units** (`meshAsRead` in `src/io/meshunits.ts`).
  `bench/meshimport.mjs` passes any `…DBG` environment switch through to the code (`STAGEDBG=1` and the like).
- **A bevel isn't a round because a cylinder fits it** (`stripFillets`' sag test, segment.ts, v0.27): a narrow strip
  between two planes is a round only when it's cut into the flats the file's other round faces would need for that
  curve (`meshSag`: what the mesh's fitted curves sag by); one flat facet in a finely cut file is a bevel. Voron's
  0.4 mm bevels came back as R0.4 rounds, and the solid then missed the mesh at each. `tests/import27.test.ts`.
- **A torus patch covers only the tube the face uses** (`surfaceFor`, brep.ts, v0.27): closed both ways, SMLib's mesher
  gives the face no triangles. Margin `min(0.3, gap / 4)`; the whole tube when the face nearly goes round it; a lemon
  torus (minor ≥ major) is kept clear of where it crosses its own axis.
- **Never hand the kernel faces that almost lie on one another.** SMLib's booleans work on exactly flush faces and
  fail, or quietly return the wrong solid, on faces 1e-5 to 5e-3 mm apart or a few thousandths of a degree out of line
  (`FindRadialSector`, ROADMAP's kernel list). So: a part a hair off square (0.003° to 0.5°) is turned square about its
  middle before faces are found (`hairOff`, `prepareTrued`; `Prepared.trued`; half a degree or more is *Stand it
  square*, offered, never done); sections read off a solid are put on its walls, the same in every layer
  (`trueSections`, rebuild.ts); pieces beside sketches must add up to the part before they're used (`mainAndPieces`).
  Snapping fitted plane normals to one another was tried (`squarePlanes`) and dropped: it made one file a mesh and
  helped none; snapping them square alone, a nudged retry of refused booleans, and a 450-face limit for mixed trees were
  each measured after v0.27 and gave no new sketch (ROADMAP's Deferred, with the numbers) — don't bring one back without
  a file it turns into sketches. The refusals aren't one SMLib bug: ~40 replayed natively stop in about ten places.
- **WASMLib builds here** with emsdk 7.0.0 (`git clone emsdk; ./emsdk install 7.0.0`, then `tools/build.sh` in WASMLib,
  about 10 minutes on two cores). The build isn't byte-for-byte the shipped `dist/wasmlib.wasm`: a kernel change is
  measured against a rebuild of the pinned commit, not against the shipped file.
- **When the volume is off and no step is to blame, try by kind** (`kindTry`, pipeline.ts, v0.27): holes and pockets
  alone, then rounds and bevels alone, before dropping every step.
- **A mixed part's directions are ranked by share** (`mixedTrees`): the axes and up to 40 plane normals, by how much of
  the surface is along or square to each; the top four are tried (two with freeform faces). Each costs booleans.
- **A thread is never dropped quietly** (pipeline.ts, v0.27): the quick check cuts a tapped hole as a plain hole of its
  thread's size, so it's allowed a fiftieth of the pitch round its wall (`tapSlack`); a tapped hole that can't be a
  step leaves its thread as a thread step (`tapsOf`); and a by-kind result says which kind stayed in the solid
  (`kindNote`). The jam nut came in with a plain hole, 17% heavy, no warning.
- **A read-back is a solid only if every face is in one** (`validateOnce`, pipeline.ts, v0.27): faces all made and a
  triangle volume that matches isn't enough — a piece that didn't close is a sheet. `solids()`' faces must be all of
  `faces`, else `unreadable` and the usual fall-back. Two of the fifty came in half sheet before.
- **A corpus file isn't done until it's built again from its steps** (`rebuilt` in `tests/corpus.test.ts`): the
  benchmark's kind, faces and seconds didn't show the jam nut's lost thread; the rebuild against the mesh's volume did.
- **Check engines do no view work** (`engine.ts`: `if (!this.meshes) continue` in the where-the-view-looks block;
  `nearestEdge` on cached boxes): a third of the Voron idler's check time was for a view nobody sees.
- **The import test corpus stays out of the repo** (`tests/corpus/manifest.json` lists 74 meshes, their STEP twins and
  parser cases, each pinned to a commit and a SHA-256; `node scripts/corpus.mjs` fetches them into the gitignored `tests/corpus/files`): their licences are GPL,
  CC BY-SA and AGPL. `tests/corpus.test.ts` skips a file that isn't there. A change to the importers runs
  `npm test corpus` with the files fetched; a change to a reader or the repairs runs a round of
  `node bench/importfuzz.mjs` (one child process per batch, so a hang or a kernel crash is pinned on its case).
- Test against **real downloads** (FreeCAD, Fusion, SolidWorks exports in `tests/fixtures`) and report
  before → after numbers (seconds, faces, steps recovered) in the CHANGELOG. Adam's own test files live in
  `tests/fixtures/mesh` (`tests/meshfixtures.test.ts` checks them); `node bench/meshimport.mjs [name]` times them and
  lists what came back (`PROF=1` for stage times, `PIPEDBG=1` / `TREEDBG=1` for why, `SAVEMESH=dir` / `SAVEBASE=dir`
  to look at the taken-apart mesh and the rebuilt solid), and `node bench/regions.mjs <file>` dumps the faces found.

### OpenSCAD import
- **Native interpreter** for the common subset (no bundled OpenSCAD binary, no WASM fallback). Produce real,
  exact solids (true arcs, real round edges). Unsupported constructs are refused **with the reason**, never
  approximated silently.

---

## 5. Releases, commits and docs

Releases are cut straight from `main`. CI (`docker.yml`) builds amd64 + arm64 images to
`ghcr.io/au12/dadcad`, and when `package.json` has a version with no matching tag it creates the tag and a
GitHub Release whose notes come from that version's CHANGELOG section.

**A release commit includes all of:**
1. `package.json` version bump — **minor** for a new capability or area (v0.13.0 snapping rebuilt), **patch**
   for fixes, follow-ups and smaller additions (v0.13.1 the Snap button).
2. `CHANGELOG.md` entry at the top, in this shape:
   ```
   ## vX.Y.Z — YYYY-MM-DD

   One or two plain sentences on what this release means for the user.

   ### Added / ### Changed / ### Fixed / ### Faster / ### Removed
   - **Bold lead-in.** What the user sees and why it matters, with real numbers where there are any.
   ```
3. `ROADMAP.md` updated: shipped items moved to **Shipped** with the version; new ideas added to **Ideas**;
   anything declined goes to **Deferred** *with the reason and when to revisit* (so it isn't re-argued from
   scratch); bump the "Last updated" line.
4. `README.md` updated: features list, **Honest limitations** kept truthful, and screenshots regenerated for any
   UI that changed (`node scripts/screenshots.mjs <url> <group,group>`).
5. Tests for the new behaviour.

**Commit messages:** a release is `vX.Y.Z: short plain summary` (e.g. `v0.12.0: mesh import rebuilds parts as
the steps that made them`). Polish between releases is `Area: what changed` (e.g. `Snap button: monochrome icon,
no vibration`) with a short body giving before → after values. No version bump for those unless Adam asks.

**Writing voice (README, CHANGELOG, ROADMAP, in-app text):** plain words a non-CAD person understands, from the
user's side ("tap an edge and the action bar offers Fillet"), concrete and specific, no marketing fluff, no
internal jargon. Say what still doesn't work, honestly.

**Every Docker project of Adam's must keep:** a 512 px PNG icon in the repo (`assets/icon.png`), an Unraid XML
template (`unraid/dadcad.xml`), the GHCR build-and-publish Action, and desktop + mobile screenshots of the web UI
in the README. Don't remove or let any of them go stale.

---

## 6. Testing

| Command | What | When |
|---|---|---|
| `npm test [filter]` | (the corpus runs in a process of its own inside the full run: with it in, the kernel's memory passed 6 GB) Engine + pure-logic tests (`tests/*.test.ts`, WASMLib in Node; mesh import always on WASMLib, as in the app), and the server's project store (`server.test.ts` runs the real server) | Every change; CI runs it |
| `DADCAD_KERNEL=occt npm test` | The same tests with OpenCascade as the modeller | Kernel or engine changes |
| `npm run build` | Type-check, bundle, pre-compress | Every change; CI runs it |
| `npm run test:smoke` | Playwright: sketch → extrude → fillet → export, desktop + phone (needs a running build) | Every change; CI runs it |
| `npm run test:snaphold` | Phone Snap-button behaviour | CI runs it |
| `npm run test:timeline` | Timeline tap-away (at the end vs rolled back), desktop + phone | CI runs it |
| `npm run test:viewfit` | Automatic framing: follows a shrinking preview, Confirm keeps new work in view, panels make room, desktop + phone | CI runs it |
| `npm run test:sketchdbl` | Sketch Select: double-click / double-tap opens a line's or circle's size on the keypad, also with the page busy between the taps, desktop + phone | CI runs it |
| `npm run test:import` | Files in without a menu: an STL dropped opens the import in the view, steps lit and confirmed, the same file remembered; a picture dropped / pasted goes to the photo tool, an SVG pasted becomes sketch lines; a hole tapped on an imported solid made a step; a tilted file stood square; desktop + phone | CI runs it |
| `npm run test:back` | Back steps back: closes the search, a menu, a tool's Parameters, puts the tool down, asks before leaving a sketch with changes, never leaves the page; desktop + phone | CI runs it |
| `npm run test:mobile` | Phone polish: start screen clear of the side buttons, menus whose names fit, the action bar within the screen, Share for STEP / DadCAD, file pickers iOS can use, a photo-only sketch kept, saved when put away, a new version a tap away, a deleted part stays deleted, the top bar below an iPhone's clock | CI runs it |
| `npm run test:sync` | Two devices on one part: brought up to date back in front, asked on a clash, *Keep both* keeps both | CI runs it |
| `npm run test:buildvolume` | The floor grid covers the bed; the build-volume box follows the printer's size, lights its button, hides in sketches, is remembered; desktop + phone | CI runs it |
| `npm run test:nav` | The view: Top turns level and never ends upside down, overhead reached and not passed, a tilted view comes level, a slide and the wheel hold what's under the pointer, Shift + middle turns, a pinch holds what's between the fingers (also as fingers come and go); desktop + phone | CI runs it |
| `npm run test:sketchsnap` | A sketch snaps to the part behind it: as it was at that step, a hole's rim as a true circle, edges below a plane, a boss's centre line and sides from the front, a hidden body left out; desktop + phone | CI runs it |
| `npm run test:sketchtools` | Sketch tools by real taps: Trim leaves an arc of a circle and a closed, constrained shape; Tangent and Parallel leave the first pick where it is; badges re-placed a frame after the view moves; a tool opened while a size is being typed opens whole; desktop + phone | CI runs it |
| `npm run test:inspect` | The Inspect menu by real taps on a part with known answers: Measure (distance, ΔX / ΔY / ΔZ, the line drawn, inches), Mass & Size, Overlaps, Section's areas, Print-in-place gaps, Thin walls, Print Check, Avoid supports looked at from underneath and fixed; nothing on the console; desktop + phone | CI runs it |
| `SKETCH_FUZZ_N=5000 npm test sketchfuzz` | Random sketches through the sketch tools, the solver and the area finder (300 in the ordinary run) | When touching `sketcher/ops.ts`, `core/regions.ts` or the solver |
| `node scripts/corpus.mjs && npm test corpus` | The import test corpus: 74 real downloads (54 run in the test, the slow ones by `node bench/meshimport.mjs`), their STEP twins and parser cases (fetched, not in the repo); CI fetches them before the engine tests | Every change to mesh or STEP import |
| `node bench/importfuzz.mjs [target] [cases]` | Fuzzing the importers with broken files (parse / prepare / convert / step); anything but a clean answer or a refusal with a reason is written to `/tmp/importfuzz` | A change to a reader or the mesh repairs |
| `npm run test:scad` | OpenSCAD import | When touching `src/core/scad.ts` / `scadbuild.ts` |
| `npm run test:controls` | Touch test of every on-model control (~an hour) | By hand before a release that touches on-model controls |

- New engine or logic code gets a `tests/<area>.test.ts`. Bugs get a regression test.
- **Quote a CI step name that has `: ` in it.** Unquoted, the YAML is invalid and GitHub silently skips the whole Tests
  workflow (a 0 s "failure" with the file path as its name) — v0.21.0 to v0.22.1 ran no tests on CI this way. Check
  with `python3 -c "import yaml;yaml.safe_load(open('.github/workflows/tests.yml'))"` after editing it.
- **Every browser suite runs even when one before it failed** (`if: ${{ !cancelled() && steps.build.outcome ==
  'success' }}` on each): give a new browser step the same `if:`, or one failure hides how the rest went (v0.23.0's
  `sketchdbl` failure skipped three suites, v0.23.1's five).
- **A browser test that depends on timing stamps its input** (CDP `Input.dispatchTouchEvent` / `dispatchMouseEvent`
  with `timestamp`, as `sketchdbl` does), never relying on waits: a loaded CI runner stretches them, and that test
  failed on CI for v0.23.0 and v0.23.1 while passing locally. Aim taps at spots checked to hit what's meant alone (the
  canvas on top, the hit test answering it), so a pass can't come from a tap landing on a label, and put panels away as
  the app does (`backStep`, the keypad's keys), never by removing their elements: the app still thinks they're open.
- **A speed-up of something that must give the same answer is checked against the old code** on thousands of random
  inputs before the old code goes (`findRegions`, v0.25: identical on 7,000 sketches), and keeps a test with answers
  worked out by hand (`tests/regions.test.ts`). `tests/accuracy.test.ts` holds every modeling tool to the exact volume.
- Check both a phone viewport (upright *and* on its side) and a desktop for anything visible.
- **Tutorials are paused** (greyed out, "Coming soon"): don't write tutorial tests, don't build tutorial
  screenshots, don't update tutorial steps — until Adam un-pauses them.

---

## 7. Avoid

- Auto-focusing inputs or summoning the system keyboard on touch devices.
- Writing over another device's newer save without asking; a file input that isn't in the page, or an extension-only
  `accept` on iOS (use `pickFile`).
- A view that rolls, flips over the top, or lets go of what was grabbed in a slide or a pinch.
- Jarring camera moves: Fit all where the work would do, a zoom where a slide would do, moving a view you set
  yourself, or rescaling when a panel opens on a part that still fits.
- Whole-app restyles, new colour schemes or layout overhauls without previews and a yes (see Graphite).
- Haptics/vibration, sounds or animations that slow the user down.
- Bloat features (rendering, simulation, CAM, drawings, cloud) and settings nobody asked for.
- Network-dependent features in the core loop; accounts, telemetry, analytics.
- GPL dependencies; large dependencies without a measured reason.
- A UI framework, or dependencies in the server.
- Silent guessing: lost references, unsupported OpenSCAD, failed reconstructions must say so.
- Breaking older `.dadcad` files.
- Shipping without the CHANGELOG / ROADMAP / README / screenshot updates.
- Building out tutorials while they're paused.
- Slow, "perfect" algorithms where a fast, close-enough one serves the print.

---

## 8. Open decisions — Adam's call, don't implement without a go-ahead

| Idea | Where it stands |
|---|---|
| **Global Beginner / Advanced toggle** in Settings that hides advanced tools everywhere, not only in sketch | **Paused** (Adam, November 2026) — don't design or build it until he brings it back |
| **Native apps** (Mac, Windows, Android, iOS), local-first, possibly sold direct with licensing | Being weighed — keep the code portable (client-side engine, no server-only logic) so the door stays open |
| **Slicer hand-off** (open in slicer, OctoPrint / Moonraker / Bambu) and **printer bed profiles** | Deferred to a later version; start with "open in slicer" links when it comes |
| **Tutorials** | Paused until further notice |

When one of these is decided, move it into the right section above and record the decision.

---

## 9. Keeping this file current

- Update AGENTS.md **in the same commit** as the change that prompted it.
- Add a rule when Adam corrects something twice, reverses a change, or states a preference ("always…", "never…",
  "I don't want…"). Write the rule and, briefly, why.
- When a decision in §8 is made, move it out of §8.
- Keep it tight: rules and reasons, not history. History belongs in CHANGELOG and ROADMAP.
- If a rule here conflicts with what Adam says now, **what he says now wins** — then update the rule.
