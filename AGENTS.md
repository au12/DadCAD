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
- **A phone on its side gets the wide layout** (`WIDE` / `LYING` in `src/ui/dom.ts`, the same words in `styles.css`; v0.30): from 820 px, or from 600 px when there's under
  480 px of height. Panels stand down the right, never along the bottom: under 820 px a tool left a strip of the part 40 px high until v0.30. The rail is slimmer there (names go under 350 px),
  and in a sketch it holds the phone's five buttons, their menus beside them. Fit, Home and the build volume are a row beside the cube when the view's too short for the column (`.stage.short`).
  Ask `wide()` / `lying()`, never `matchMedia` with a number. `tests/sideways.mjs` checks it.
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
- **Three tools: Measure, Section, Print check** (Adam's pick from the mockups, v0.29). There were eight. Something new about printing is a line in the Print check, not a tool of its own.
- **The Print check is a list that opens into cards** (his "A, opening into B"): worst first, each with a number that's also pinned on the part; tapping one shows a picture, a sentence or two on why, and the fixes. `src/print/check.ts` decides what's said (pure: meshes and the kernel's answers in, findings out), `src/ui/printcheck.ts` shows it, `src/print/fixes.ts` makes the steps.
- **One set of rules**, for the Print check and the look before an export alike. Every limit is in `docs/printing.md` with its source; change the two together.
- **Every number shown is held to a hand-worked answer** (`tests/inspect.test.ts`, `tests/printcheck.test.ts`, `tests/printspots.test.ts`, `tests/measurewords.test.ts`, `tests/inspect.mjs`). A new readout gets a case there.
- **Words a first-timer knows.** "Lay it on its back", not "rotate −90° about X"; what goes wrong, then what to do. One line in the list, at most three sentences in the card.
- **A fix is offered only where it helps**: the check is run on what it makes (`tests/supports.test.ts`), and turning the part is offered only when the other way up leaves less to put right.
- **What's meant stays off the list** ("It's meant to be", kept in the project) until it changes by more than a tenth.
- **Ledges and bridges are measured on the faces, not the triangles** (`src/kernel/printspots.ts`): how far from the nearest wall that holds it, along the way a slicer would string its lines.
- **Walls (`src/view/thin.ts`):** two faces opposite each other (`OPPOSED`: within about 25°); a thread's crests and a bevel's tip are sharp edges, not walls. A measurement is put back on the true surface (`bulge`), and a fiftieth of a line is allowed (`slack`). Upright walls go by lines, floors by layers.
- **A test print is the part itself, cut out** (`src/kernel/trial.ts`), standing the way the part stands, so it prints the same. What it finds out goes into that hole, or into what every export gets (`src/print/trial.ts`).
- **Calibration belongs to a printer** (`src/core/calibration.ts`): another printer or nozzle picked has its own.
- **Measure says what the part says, not where the taps landed** (`src/core/measure.ts`): ΔX / ΔY / ΔZ run between the closest points the kernel gives, or between centers for two round things.
- **Areas and volumes in an inch part divide by 645.16 and 16387.064**, never `fmtBare` (a length) with "in²" after it.
- **What hangs is shown from underneath** (`fromBelow`).

### Look
- Monochrome UI with the **marigold** accent; tokens live on `:root` in `src/styles.css` (`--ink`, `--paper`,
  `--marigold`, `--teal`, …) with a dark theme. Use tokens, never hard-coded colours. `--ink` and `--paper` are the same in both themes (for what stands on marigold): text on the
  app's own surfaces takes `--fg`, `--muted` or `--ink-2`. `tests/readable.mjs` measures every screen in both.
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
  benchmark: `DADCAD_KERNEL=occt npm test` runs the suite on OpenCascade, and both kernels must pass. Volumes, areas and
  centers on SMLib are exact to about eight figures since v0.28 (`wl_GaussSums` in its `SmFace.cpp`), and quick: tests hold
  them to that. **The four-way benchmark is the gate:** don't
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
- **No second kernel** (Adam's call, December 2026: "fix our own kernel only"). What SMLib gets wrong is found and fixed in
  SMLib, or done another exact way with it; nothing extra to download, and never a wrong part kept quiet about.
- **A result is looked at before it's believed** (v0.28; `boolean` in `geom/wasmlib/index.ts`, `kernel/blend.ts`,
  `kernel/hollow.ts`, `kernel/verify.ts`). A boolean with gaps, a wall left inside or nothing where something must be is asked
  another way (`WAYS`: sixteen times as big or a sixteenth, `resized`, as SMLib tells what meets from what doesn't by fixed
  distances, by powers of two so that not a digit is lost; the tool or the part in halves; what's round the tool kept), a fillet or shell that isn't what was
  asked for is made in groups or slab by slab, and what still isn't right is refused with a plain message. SMLib says
  SM_SUCCESS to wrong answers: new code that calls it directly does the same or goes through these. While mesh import tries
  pieces to see which will do, wrap it in `hasty(f)`: there a refusal is as good an answer (it doubled import times).
  Looking has to be cheap on a big part: past 150 faces only the faces a round changed are weighed (`addsUp`, `LOTS`), and
  which skin lies inside which is told by a few lines askew through all of them (`wl_LabelsHold` in WASMLib), not by a mesh
  of the whole part.
- **A round or bevel leaves the rest alone** (`strayed` / `sameElsewhere` in `kernel/blend.ts`): every face it doesn't come near
  must still be there, as it was, or the two parts are compared all over. SMLib took the far end off a rod with the round beside
  it, and an earlier step's round went sharp again, both without a word. Nothing of a picked edge may be left standing
  (`standing`), no flat face may lie parallel to one beside the edge and level with none (`noSteps`: a tool's own side, a fifth
  of a millimetre off the wall), and the whole of a smooth line is done or another way is tried (`allAlong`).
- **Nothing nobody picked is ever rounded along with the rest, and a corner is the same whatever else was picked.** The two rules for sets of edges. Once a corner
  is round, a kernel's next round runs on through it along the edge beyond (54 mm of a pocket's rim, two sides of a hexagon's top), so places on every edge next
  to the picked ones are held to staying where they were (`besides`), at every step. A set is held to its edges and corners one by one: `bench/addup.ts`, and for the
  random ones of `bench/sets.ts` (`OCC=1 ADD=1`), OpenCascade's too. When they differ OpenCascade is the odd one out four times in five.
- **The order at a corner where inside and outside edges meet** (`inTurns` in `kernel/blend.ts`, fillets). All three of its edges picked: the odd one first (a rib's
  sloping edge before the corners round its foot, the inside corner of a T before its top edges), and the two others run on round what it made; the kernel, asked
  for all at once, puts a lump of its own there, another shape at another size. Two of the three: the one of the third's kind first, or it runs on along the third;
  what's left is what a ball rolling up there leaves (0.047 R³ more than the round straight up, `tests/rims.test.ts`). Those of a kind that meet go in one turn
  where they can; where they can't, those that meet round an edge of the other kind still do, and those that meet none of the other kind come last (`loose`), made
  as they'd be on the part before any of it. Anything else is tried after that: inside then outside, the other way about, one at a time.
- **Bevels of both kinds at one corner have a flat side across it** (`facetsOf`), as the kernel and OpenCascade put there when asked for the three alone.
- **A bit of flat too narrow for the round, between a wall and a side that falls away** (`kernel/narrow.ts`): a rib drawn from a boss's outline has 0.16 mm of it, and
  most ribs are drawn so. The slope is carried on up to the wall, the edges done on that, and what was added cut level again unless a round took it all in.
- **What's put in must not hang over where its face stops** (`hangsOver` there): SMLib ended a bevel level with the flat bit all across, a fin 2.4 mm high over the slope.
- **A stand-in is never made of a stand-in** (`standIn`), or a no goes on for ever. And what's spent on one doesn't count for the part (`had` in `blendAt`).
- **A direct answer with scraps in it** (faces under 0.02 of the size squared, `clean`) is taken only if no other way does better.
- **A corner as big as the round** (`ballsOf`, `tests/samesize.test.ts`): a ball or the tip of a cone there; SMLib refuses most sizes of it, or folds two of four.
- **Rounds put in that meet round an outside edge go on until they meet** (`mitres` in `cornersBy`): one ends square with its own side, the other goes on past
  it as far as the first one's round, carried on (`airOver`); which one is told by the angles, never by the order they were picked in, and the other
  way about is tried too. Three in a corner get the kernel's own ball patch, made on a stand-in of nothing but those three faces (`cornerBlock`). A
  rib's sloping top against a round boss (`slantBlock`): the kernel's round on a stand-in too, made 64 times as big and brought back, as its rounds
  wander in and out of the wall they should just touch by an edge's tolerance, and what strips that leaves are taken out (`K.slim`). All held to what
  a ball that size can't reach in `tests/ribs.test.ts`; OpenCascade is up to a tenth off at some of these.
- **Where a side goes over into the wall smoothly, its edge runs out to nothing there** (`runsOut` in `kernel/ends.ts`), and so does what's cut off, kept in front
  of the wall. SMLib went on into it: up to 2 mm³ of a wall gone beside a bevelled rib, without a word.
- **An edge that turns straight back isn't the same line** (`runningOn`): compare the way one arrives with the way the other leaves, never the two lines alone.
- **Over a hole beside the wall** what's put in along a floor's edge has the hole carried on up through it (`carriedOn`), its sides leaning as they do below.
  Only an outline whose edges stand out is a hole: a boss's foot is one in the floor too.
- **A round refused after another of its size is made together with it** (`roundedWith` in `engine.ts`): the corner where they meet is one shape, and neither
  can be made after the other. And the biggest size that would fit is worked out only once nothing else has helped (`TooBig`): it's a dozen tries.
  Where one of several edges runs along a strip too narrow for the size, that's what is said, and how wide it is (`stripBeside`), not "try fewer at a time".
- **A bevel round a corner tighter than itself** is the outline moved in by as much all round: it comes to a point at the corner's
  middle and the sides mitre below that (`tightCorners`, `tipOf`; held to the exact volume in `tests/bevels.test.ts`). SMLib puts
  a cushion there, and OpenCascade something worse. A round there is left to the kernel's patch: the two are alike.
- **What's cut off as a solid of its own starts a little out in the air** (`up` in `corners`, `kernel/blend.ts`): with its flat side on
  the part's own face and a third face touching there, SMLib loses its way. Not where it ends at a wall: that has a way of its
  own. Distances like that shrink with a small round (`small()`), or a part a tenth as big comes out differently.
- **A round or bevel that ends at a wall of more than one face** (a lug beside a plate with rounded edges; `kernel/ends.ts`, `stopsOf`
  and `corners` in `kernel/blend.ts`; v0.28): SMLib ends it on one face carried on, and took up to a quarter too much. The wall is seen
  from the side as one outline (straight along its lines, or round an axis); a flat-bottomed groove as wide as the round goes on into
  it, what that took of the wall is put back, then the piece between groove and round goes. Don't cut with a tool that comes to
  nothing level with a face: SMLib gets lost where the two hardly meet. What came off is held to what should have
  (`tests/lugs.test.ts`, `bench/lugs.ts`; `OUT=1` in `bench/corners.ts` does every outside edge of its table).
- **The lists of what meets where are kept** (`edgeSides`, `meetAt`, `Corners` in `kernel/meets.ts`): the same list each time, so read
  it, never change it. A round on every edge of a gear took 80 s to refuse without them.
- **A round goes by where its two faces meet, not by the edge between them** (`meetNow`, `crossingOf` in `kernel/meets.ts`; `carried`, `wayOut` in `kernel/blend.ts`): an
  imported edge lies up to a few hundredths of a millimetre off. A flat side in two pieces whose planes are a hair apart is one face where an edge
  ends (`flush`), and a side the part stops at isn't a wall (`wallAt`).
- **What a check asks has to be true of a right answer**, or it refuses one: a round's middle is no further from the skin than anything else that was close by
  (`spotsOf`), a bevel's own flat isn't a step (`noSteps`), what's off to begin with is held to being no further off (`addsUp`). Try a new check on
  parts it should pass as well as on those it should catch.
- **Past `LOTS` faces ask the kernel about the places that matter** (`lookAt`: 0.3 ms each), don't mesh the part: six fine meshes of a 600-face part were 12 of the
  15 seconds a small round on it took.
- **A bevel's size is a straight line from the edge, on both faces** (`chamfer`, `chamferTool` in `geom/wasmlib/index.ts`; v0.28).
  SMLib sizes its bevels by a ball, which is right only between faces that run straight on from the edge as far as the bevel goes
  (`evenBevel`): beside a round face it came out up to three times too big, from v0.16 on. All others are solids made here, cut
  off or put in. What makes them come out: the points lie on the part's *skin* (the face, what it carries on into without a corner,
  the surface running on past its end: SMLib's nearest point stops at a surface's rim); edges that carry on into one another
  share one clearance and are sewn into one tool before it's used; a tool's sides cross the faces, an edge of it never ends on one; its
  corner is no deeper than it has to be, or it runs into itself where the edge turns sharply; two bevels that meet round a corner
  that stands out both run on past it, and what they share there goes too; a skinned tool can come inside out (`settleRegions`).
  `tests/chamfer.test.ts`, `tests/bevels.test.ts`, `bench/corners.ts` (inside corners of plates, rods and blocks, against
  OpenCascade). Two that aren't alike there and are both right: a round wider than the side it's on (ours is cut off level with the
  top, theirs drops to touch its edge), and one that ends at a slope (ours goes on up the slope, theirs stops square).
- **Where a part stands in a row of builds can't matter.** Nothing in the kernel is gone through by address (WASMLib's
  `WlOrdered.h`), pieces that only meet are made to lap (the wedges in `hollow.ts`), and what the kernel has refused once isn't asked
  again (`refused` in `blend.ts`). `tests/samepart.test.ts`, `bench/sameness.ts` (random parts turned and at other sizes).
- **How much work a step gets is counted, never timed** (`geom/patience.ts`): it's told no after the same number of tries on a phone
  as on a desktop. One small piece put in or cut off counts for a third (`spend`): a round's thirty pieces aren't thirty tries.
- **A step with nothing left to do isn't a failure** (`Idle` in `engine.ts`, `idle` in its status): the part stays as it was and the step says why.
- **Is a point in or out of the material** (`Point3DClassify` in WASMLib's `SmBrep.cpp`): by rays askew to everything, two clean ones having to
  agree where a face's crossings have to be searched for, and never fatter than the part's own tolerance, whatever counts as on the skin.
- **A loft's flat and conical sides are planes and cones** (`withAnalytics`), so they can be sketched on, measured and hollowed.
- **No line where there's nothing to see** (`unify` → WASMLib's `seamsAway`, after every step): a round side cut in two only because its
  surface starts there is one face again.
- **Threads and knurls on a rod that isn't whole** (a flat, a keyway, a cross hole) are cut out of what's there (`kernel/around.ts`),
  never swept and joined.
- **Draft goes wall by wall** (`kernel/taper.ts`), each leaned about its own line and the walls joined again where they meet;
  the same as OpenCascade's in every case both make (`tests/taper.test.ts`, `bench/taper.ts`).
- **Whatever tries several ways frees what it doesn't give back** (`within(f, keep)` in `geom/index.ts`): a big part's rounds
  can take dozens of tries.
- **A hair out of line** (`hairApart` in WASMLib's `bind/check.h`): two bodies with a side, axis or corner 2e-8 to 0.0075 mm
  off the other's is where a boolean is wrong without a word. There, and only there (looking costs as much as the boolean),
  the result is held to points on both bodies (`booleanWitness`), slivers under 0.00002 mm wide are taken out
  (`withoutSlivers`; SMLib gets lost on them in the *next* boolean), and the tool is lined up by up to 0.00005 mm when it
  has to be asked again. Points on the skin say nothing where both skins lie within a hair of each other: those are asked a
  little in from and out of it as well (a cone's hole was filled in, a copy of the part beside it).
- **Every wall of a shell is looked at along its edges, and for cracks** (`checkShell` in `verify.ts`): what's wrong there is often too small to
  be met by places spread over the faces (a bit of wall 3 mm² big was missing, one time in three without a word), so places just inside every edge
  are asked too, and one that looks wrong is settled by the kernel (`contains`). From the skin a step of 0.02 mm out that comes to plastic
  facing it, where wall should be, is a crack. Pieces that only meet along a line are made to lap (`across` in `hollow.ts`), or a wall round a countersunk hole has a gap 0.007 mm wide
  right through it.
- **Random checks are the gate for kernel work** (`bench/random.ts`): `bench/csgfuzz.ts` (boxes, rods, cones, balls and
  rings against exact lines through them), `bench/cubes.ts` (counted cubes), `bench/stepround.ts` (STEP out, seams taken
  out, and back), `bench/stepfuzz.ts` (whole steps against OpenCascade — which is wrong about as often: look at each
  difference). A change to SMLib, the booleans, the mesher or the STEP code runs three seeds of what it touches, one of
  csgfuzz with `HAIR=1`: nothing may be wrong without a word. `tests/random.test.ts` runs a little of each.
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
- **A face's triangles are looked at, and made again when they're wrong** (WASMLib's `bind/mesh.h` `append_remeshed`,
  `bind/facemesh.h`; v0.28): folded, cut across the surface, or lost where an outline just touches itself or runs into a
  cone's tip. An edge that runs into a pole takes the angle it has just short of it, never the pole's own. An imported face's
  edges lie a little off it (0.05 mm on a big round): the triangles are held to no more than that, and a point along an edge is
  one on the edge's own curve, not one that's near it (its tolerance can be a quarter of a millimetre). `tests/stray.test.ts`.
  Corners may be as loose as their own tolerance says: held to more, a face with edges 0.001 mm long was left with its wrong
  triangles, a boss saved 850 mm³ short. **Triangles known to be wrong are never given out**: WASMLib names the faces it can't get
  right (`wrong`), they're asked for at four other settings, then the step says so, the export refuses, and `weigh` leaves them be.
- **What a part weighs is worked out twice** (`weigh` in `verify.ts`): the kernel's volume is held to the one the drawn mesh
  gives, and only where the two disagree is the part meshed finer and the triangles believed. (SMLib's own sums were 0.3 to
  5% out on threads, balls, rings and turned splines until v0.28.)
- **The kernel can fall, and must never be used after it** (`fell`, `KernelFell`, `restartWasmlib` in `geom/wasmlib/index.ts`;
  `startAfresh` in `kernel/worker.ts`). A trap leaves its memory half-changed and skips every destructor: every call after
  one is refused, whatever `try` it's inside. The app's worker starts a fresh kernel, builds the part again and leaves out the
  step that did it, by name; an import asks once more for the plain solid. Don't catch a trap and carry on, and don't look for
  one by its message: ask `kernelFell()`. `tests/kernelfell.test.ts`; `kernel.call("fall")` makes it happen in the app.
- **What never comes to an end can be stopped** (`look` / `stop` in `kernel/client.ts`; v0.28): a request that's taken ten
  seconds says which step it's on, with a Stop button. A worker in the middle of a call can't be asked anything, so it's ended and
  a new one started; whoever was waiting gets `Stopped`, and the part is built again without that step (`leaveOut`, said in its
  message) until it's changed. The engine tells which step it's on (`onStep`): new work that can take long says so too.
  `tests/stop.mjs`; `kernel.call("hang")` makes one in the app.
- **What's built after a step that was left out goes by a key of its own** (`status.out`, and the key folded with "without", in `evaluate`; v0.30.1). Results are kept by a key that covers
  every step before them, whether it worked or not: from v0.28 on, a slow step after one that had been stopped was kept as if that one were in, and read back so the next time, without a word. A
  step to leave out is left out before anything kept is looked at. Anything new that makes a step's result depend on more than what the steps say has to be in the key.
- **The page can go down in the middle of a step** (`src/kernel/wentdown.ts`; v0.30.1): a phone takes a page's memory back when a part needs too much, and every start opened the same part.
  A build that takes over 0.3 s is written down with the step it's on, and crossed out once it's drawn, or the page is put away or closed. Still there at the next start, that step is left out
  on this device until it's changed (`leave`, `leftOut`), never in the part itself; twice with no step to blame, or four times, and the part isn't opened by itself. In an app that's in
  `localStorage`, in a browser in the tab's own `sessionStorage` (another tab building something hasn't gone down). `tests/wentdown.mjs` brings the page down for real.
- **What's no longer wanted is freed after each request** (`track` / `tidy`, `Engine.holds`): the garbage collector doesn't
  know how big a shape is in the kernel and came too late, if at all (a knob resized sixty times held 1 GB; 241 MB now, and
  flat). Whatever keeps a shape past a request says so in `holds`. `tests/tidy.test.ts`.
- **A kernel change is recorded and played back under a memory checker** (`bench/record.ts` here; `tools/native/player.cpp` in
  WASMLib, built with `-fsanitize=address`): every call a test or an import makes, made again natively. In WebAssembly address
  0 can be read and freed memory is just memory, so a bug shows as a crash somewhere else, or not at all: the dozen and more
  found this way in December 2026 were behind "null function or function signature mismatch" and "table index is out of
  bounds". And nothing in the bindings may go by an address (which of two edges comes first, say): the same file read four
  times gave four different parts until v0.28.
- **A mesh kept as a mesh is a solid of its flat areas** (`Body.facets`, WASMLib's `brepFromMesh`; v0.28), any size of file,
  thinned to `MESH_MOST` triangles by how far that moves the surface. It's cut, joined and split on its triangles by Manifold
  (`onTriangles`, `geom/wasmlib/facets.ts`), never by SMLib's booleans; the edges between its facets are `quiet` (not
  drawn, not picked, not what a round is asked for), and its saved form starts with `~`. `tests/keptmesh.test.ts`.
- **A wall behind a small round goes straight up** (`behindRound` in `hollow.ts`): where a rounded edge is smaller than the
  wall, the cavity's corner is sharp, and its walls run on to where they'd meet, as if the round weren't there.
- **Faces that come from a file** (`geom/seams.ts`, v0.28): most CAD programs write a rod's side as two circles with no seam,
  and SMLib needs one: read as they are, a dome is 0 mm³ in a part called sound. `seamed` gives them one, and every edge
  carries the name the file gives it (`ids`) so `brepFromFaces` joins what the file says is one, not what lies close. An
  import whose triangles don't close says so (`looseImports` in `engine.ts`). STEP angles come in the file's unit too.
- **What's written to STEP is plain where it's plain** (WASMLib's `plain_of`): rods, cones, balls, rings, lines and circles,
  however SMLib holds them; other programs can only work with those. Two solids that touch are two solids.
- **Revolve across the axis** (`revolveRegions` in `engine.ts`): kernels only sweep what lies on one side of the axis
  (SMLib quietly makes a broken one-face part otherwise), so the engine cuts the profile at the axis — folded and swept
  once all the way round (or from half a turn for a shape the same on both sides), each side swept and joined part of
  the way. Which side of each skin is solid is worked out afterwards (`settleRegions(p, true)`): SMLib takes a ring's hollow
  for a second solid, and a turn of exactly 180° comes inside out about once in a thousand. A profile's end within 2e-5 mm of
  the axis is put on it (`ontoAxis`): a hair off, the kernel made an invalid part or fell over on the next cut.
  `tests/revolve.test.ts` checks volumes against the exact ones.
- **Crossings are solved, never looked for along a polyline** (`core/crossings.ts`; lines, circles, arcs and splines against
  one another and themselves). Two crossings inside one step of a polyline went unseen, and the shape between them wasn't
  there to click. A change to `regions.ts` or `crossings.ts` runs a few thousand of `bench/shapes.ts` (which shapes are
  found, against counting on a grid); one to how a sketch becomes a solid (`engine.ts`' drawings, the profile code in the
  backend) runs `bench/sketches.ts` (random outlines pushed, turned, swept and lofted, against the exact volume).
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
- **A round face is fitted to all of its corners once more at the end** (`settle` in `convert.ts`), and where seven in ten of them agree ten times
  better than all do, to those: the rest are a triangle of the face beside it. While faces grow a surface is only asked to come within the tolerance,
  and a 1.1 mm round came in as 1.05. A fit holds the length of an axis (`lm` in `fit.ts`), and a face's own point is never at a cone's tip.
  Only where the face is really off (by a tenth of the tolerance), and only on five different lines round its axis: a circle goes through any three or
  four, so eight corners on four lines always "agree", and whole imports came back as facets for it.
- **Each edge is picked once** (`toSteps`): a round that comes in as eight faces is one edge, not eight picks of it.
- **A corner halfway along a straight edge isn't a corner** (`dropMidpoints` in `repair.ts`): it's off the round face the rim is part of, and gave holes flat sides.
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
- **A face is what it is, whoever made it.** SMLib calls every face a revolve sweeps a surface of revolution; WASMLib's
  `faceInfo` names the cylinders, cones, balls and rings among them (`plain_of`). Tools that need a round face must work
  after a revolve.
- **Don't ask for a volume where a look will do.** `hasMaterial()` (topology only) says whether anything's left. Check
  engines set `meshes = false` (nothing to draw).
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
  of a kind the writer can't write as it is (`stepWritable` in WASMLib says: an offset surface, a twisted revolve) is copied and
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
- **Rebuilt faces are joined by name, not by what lies close** (`namedByPlace` in `geom/seams.ts`, v0.28): the two sides of one
  edge carry one name into `brepFromFaces`. And nothing is asked of a face before it's sewn: measuring one gives it trim
  curves, and the sewing then goes another way (two downloads were left open by it).
- **A gap left in the shell is closed with the mesh's own triangles** (`besideGaps` in `brep.ts`, at most `MENDS` times): the
  round faces beside it first, then the flat ones; everything else stays exact. A part that came in as a mesh before is a
  solid with a few facets where two rounds meet badly.
- **A face is held to the mesh between its points as well** (a fitted patch at every triangle's middle; a whole band only
  where the sides of its rims lie on it), and **what's off is blamed on its own face** (`offMesh` goes face by face). Where a
  round or bevel lies beside faces that do fit, the step alone stays in the solid (`offCauses`): turning the faces into
  facets as well made one part three times as big.
- **A pocket's flat walls face the bit of floor beside them** (`findPockets`, v0.28), not the middle of the floor, which can lie
  behind a wall of an L or a letter: held to the middle, only an X of a calibration cube's letters was a pocket.
- **A hole or pocket with something standing in it isn't one** (`things` in `features.ts`): a clearance test's loose pin would
  go with the cut. Its own thread doesn't count. Pieces are only joined where they meet (`piecesMeet` in `deviation.ts`),
  and scraps that hold nothing (two or three faces back to back) are left out.
- **A lump beside the sketches isn't the last word** (`pipeline.ts`, v0.28): when a tree comes with leftover pieces and rounds
  are still in the solid, those are taken off and the sketches tried again; most often it's the rounds that made the lump.
- **When the volume is off and no step is to blame, try by kind** (`kindTry`, pipeline.ts, v0.27): holes and pockets
  alone, then rounds and bevels alone, before dropping every step.
- **Faces that all but meet are made to meet** (`trueup.ts`, v0.28) before a solid is built of them: moved and leaned by the least that brings those
  sharing a corner together in it, level with x, y, z and one another where they all but are, never more than a fifth of the tolerance further from
  the mesh; what pulls hardest gives way. Without it corners were up to 0.02 mm off the faces round them, and steps on the import failed later.
- **What an import settles on is built once the timeline's way** (`careful.look` on): the steps on the solid (`validateOnce`), and the steps on the
  sketches (`treeFor`). The mesh says what's right while it looks; the timeline has no mesh to ask.
- **What's checked is the whole list on the part.** Trying one round by itself (`extendFailedBlends`) leaves the engine with that round alone: the body to
  hold to the mesh is kept from before. (Every step looked wrong then, and imports lost good ones or took four times as long.)
- **A corner off the mesh is the feature's it lies on, not the kept face's beside it as well** (`offCauses`). And a round that won't go on after a fix stays in
  the solid, with one more round of checking: a part that's right beats one with one more step.
- **A pick lies halfway along its edge** (`edgeMid`), never at its end, where the next edge is as near. Two faces that meet at 30° do it four times the
  round's size away from it.
- **Sizes are rounded no further than they were measured** (`niceSize`: twice the tolerance or 0.2%, a hundredth only when nothing else fits), and a sketch's only
  where the part stays the same (half a percent, or half the tolerance all over), else in finer numbers, else as drawn. An outline's arcs run through
  their corners exactly, or it isn't closed.
- **How much a mesh's part holds** takes in what its flat triangles cut off its round faces (`sagVolume`): on a small ball that's over a hundredth.
- **Random parts out as an STL and back** (`bench/meshround.ts`, seeds of plain, `SLANT=1` and `STEPS=1`) for every change to the import: each comes back a solid, its
  volume within a thousandth, nearly all of them exactly. `tests/random.test.ts` runs a few, `tests/meshexact.test.ts` holds sixteen to the part itself.
- **A mixed part's directions are ranked by share** (`mixedTrees`): the axes and up to 40 plane normals, by how much of
  the surface is along or square to each; the top four are tried (two with freeform faces). Each costs booleans.
- **The last resort is held to a hundredth** (`pipeline.ts`): a plain solid whose volume is further off than that stays a mesh; nearer, it comes in and says how far off it is.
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

### The phone apps (`apps/ios`, `apps/android`; v0.30)
- **Shared screens, native core** (Adam's pick, December 2026): the apps show the web app's own build in a web view, so they always match; the kernel, then the 3D view, become native
  behind the same interfaces. Never a second set of screens.
- **No server by default.** With none connected nothing speaks of one: no sync sign, no "not reachable". *Settings → Server* connects one.
- **The bridge is `src/native/host.ts`**, one message each way; both phones answer the same names, and `docs/apps.md` says what for. `host` is null in a browser: ask it, never the user agent.
  The page never asks a server itself (`tests/apps.mjs` fails if it does), and never sees the key.
- **A key for each phone** (`/api/devices`): the password is used once and not kept. The server keeps the key's hash. Plain http goes to home addresses only (`Address.swift` / `Address.kt`, the same
  tests in both).
- **Anything saved is kept twice**, in the web view's storage and among the app's files (`keep`), which is what the phone backs up.
- **What the page is told at its start** (`window.__DADCAD_HOST__`) **is said again when the server changes** (`tell` in both apps): the phone can take the page's memory back at any time, and the
  page that starts again goes by it. And what a phone refuses to keep (its keychain, on an app that isn't signed) is written down, never passed over: it said "Connected" and wasn't.
- **The first word to a machine at home makes an iPhone ask whether DadCAD may**, and until that's answered every request fails as if there were no network: `Server.swift`'s `hello` asks again once it's
  answered. The simulator never asks, so a change there is tried on a real phone.
- **What's typed into stays in sight above the phone's keyboard** (`watchKeyboard` in `src/app.ts`; windows end at `--app-h`, clear of the clock). An iPhone lays its keyboard over the page and
  leaves the page as tall as it was: `tests/apps.mjs` plays that. Return presses the window's button (`App.onKey`): don't handle Return in a field as well.
- **In an asset catalog, write a number with its decimal point** (`"alpha": "1.000"`): `"1"` is read as one out of 255, and the app started black. `CoreTests` checks the launch screen's colour.
- **The page is started again however often the phone takes its memory back** (`Restarts` in both apps, the same tests in both; v0.30.1): only one that goes down six times in a row, each within a
  minute of starting with DadCAD on screen, is asked about first. Counting them all left an iPhone on an empty screen after days of ordinary use. Never start it in the background: it's taken again.
- **What's written down** (`src/record.ts`): code that can fail gets its line; `clean` takes out names, addresses and keys, and has a test for each. What people call their parts stands in “curly quotes”
  in every message, so that it can be taken out; `App.nameless` takes out what the open part, its steps and its bodies are called wherever else it stands.
- **One version, one release:** `docker.yml` builds the image and both apps, and the release fails if a package is missing. It fetches each package by its name: everything the run left is more
  than can be unpacked (v0.30.0's first try stopped there). `ios.yml` and `android.yml` can be started by hand.
- **The iPhone job asks for one of GitHub's newer Macs, and `docker.yml` for an Intel one when none took it** (`ios-intel`; v0.30.1): GitHub gives a job that has waited a quarter of an hour up. On an Intel one the simulator
  takes two to four times as long, so it isn't the first choice. The job says that a Mac has it (`began`): one that failed its tests gets no second try there.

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
| `DADCAD_KERNEL=occt npm test` | The same tests with OpenCascade as the modeller; files that start with `// @wasmlib` are left out (held to exact answers OpenCascade doesn't give, or about our own kernel) | Kernel or engine changes |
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
| `npm run test:stop` | A question and a step that never end: said after ten seconds, stopped by the button, the part built again without that step, tried again once it's changed | CI runs it |
| `npm run test:inspect` | Inspect by real taps on parts with known answers: Measure (the whole part, one thing, two things, inches), Section, the Print check (its list, a card, a fix, *It's meant to be*, turned the better way up), a test print, calibration, the old names in the search; nothing on the console; desktop + phone | CI runs it |
| `SKETCH_FUZZ_N=5000 npm test sketchfuzz` | Random sketches through the sketch tools, the solver and the area finder (300 in the ordinary run) | When touching `sketcher/ops.ts`, `core/regions.ts` or the solver |
| `node scripts/corpus.mjs && npm test corpus` | The import test corpus: 74 real downloads (54 run in the test, the slow ones by `node bench/meshimport.mjs`), their STEP twins and parser cases (fetched, not in the repo); CI fetches them before the engine tests | Every change to mesh or STEP import |
| `node bench/importfuzz.mjs [target] [cases]` | Fuzzing the importers with broken files (parse / prepare / convert / step); anything but a clean answer or a refusal with a reason is written to `/tmp/importfuzz` | A change to a reader or the mesh repairs |
| `node bench/run-ts.mjs bench/csgfuzz.ts` (`cubes.ts`, `bores.ts`, `stepround.ts`, `stepfuzz.ts`) | Random parts held to plain geometry (`N=`, `SEED=`, `HAIR=1`, `MESH=1` for bodies kept as meshes), a little of which runs in `npm test` (`random.test.ts`) | A change to SMLib, the booleans, the mesher or the STEP code |
| `node bench/run-ts.mjs bench/meshround.ts` | Random parts out as an STL and back in as solids (`N=`, `SEED=`, `TOL=0.1,0.02`, `STEPS=1`, `SLANT=1`, `SPLINES=1`), against the parts themselves | A change to the mesh import, or to how the kernel sews faces |
| `node bench/run-ts.mjs bench/corners.ts` (`lugs.ts`, `sameness.ts`, `taper.ts`, `copies.ts`) | Every inside corner (with `OUT=1` every outside edge) of a table of plates, rods and blocks, rounded and bevelled, against OpenCascade (`PART=0/8` a part at a time: with OpenCascade in, two at once run out of memory); lugs and rims beside plates with square, rounded and bevelled edges; random parts turned and at other sizes, against themselves; random drafts; a part joined to, cut by and crossed with a copy of itself a hair away | A change to rounds, bevels, shells or drafts |
| `node bench/run-ts.mjs bench/sets.ts` | Several edges at once, picked at random, on thirty parts of the sort people make (`N=`, `SEED=`, `PART=`, `SAY=1`), held to the same thing at twice the size and, with `OCC=1` (a part at a time), to OpenCascade's own answer; `ADD=1` says which of the two agrees with the edges done one by one | A change to rounds or bevels |
| `node bench/run-ts.mjs bench/addup.ts` | Every edge, every inside corner and every outside edge at once of each part in `tests/everyday.ts` and `bench/parts.ts`, held to the edges and corners one by one (`PART=`, `TYPE=`, `R=`, `SAY=1`); four of them run in `npm test` (`everyedge.test.ts`) | A change to rounds or bevels |
| `node bench/monkey.mjs <url>` | Random use of the whole app in a browser (`N=`, `SEED=`, `PHONE=1`, `PHONE=side`): nothing on the console, nothing that grows without end, the part still builds | Before a release |
| `node bench/run-ts.mjs bench/shapes.ts` (`sketches.ts`) | Which closed shapes a random sketch has, against counting on a grid; random outlines pushed, turned, swept and lofted, against the exact volume | A change to `crossings.ts`, `regions.ts` or how a sketch becomes a solid |
| `npm run test:apps` | The screens as they run inside the phone apps, the phone's side played by the test, against a real server with a password: by itself, connected, a part sent up, files out and in, the storage cleared, a kernel fall named in the report, signed out | CI runs it |
| `gradle :app:testDebugUnitTest` in `apps/android`, `apps/ios/tools/check-core.sh` | The apps' own logic: addresses, kept parts, the record, connecting to the real server | A change to an app or to the server's API; CI runs them for a release |
| `npm run test:sideways` | A phone on its side, three sizes: nothing over anything else, room left to see the part in a tool, the keypad whole, the sketch's buttons in the rail, turned upright and back in the middle of a sketch | CI runs it |
| `npm run test:wentdown` | The page really brought down in the middle of a step, as an app and as a tab: the step left out and said so, *Try again*, a tool open at the time, a part that does it every time | CI runs it |
| `npm run test:readable` | Every word can be read: some thirty screens in the light theme and the dark one, the colour of all their text held against what's behind it (3 to 1 at least) | CI runs it |
| `apps/android/tools/emulator.sh`, `apps/ios/tools/simulator.sh` | The apps themselves, used by touch, against a real server; a picture of each step in `shots/` | A change to an app; CI runs them for a release |
| `npm run test:scad` | OpenSCAD import | When touching `src/core/scad.ts` / `scadbuild.ts` |
| `npm run test:controls` | Touch test of every on-model control (~an hour) | By hand before a release that touches on-model controls |

- New engine or logic code gets a `tests/<area>.test.ts`. Bugs get a regression test.
- **Long checks run in a frozen copy** (a git worktree of what's committed, with its own copy of `node_modules/wasmlib`), never in the tree that's being
  changed: a file edited half-way through made an hour's run worthless. Runs with OpenCascade in take 2.5 to 5 GB: one at a time.
- **Quote a CI step name that has `: ` in it.** Unquoted, the YAML is invalid and GitHub silently skips the whole Tests
  workflow (a 0 s "failure" with the file path as its name) — v0.21.0 to v0.22.1 ran no tests on CI this way. Check
  with `python3 -c "import yaml;yaml.safe_load(open('.github/workflows/tests.yml'))"` after editing it.
- **Every browser suite runs even when one before it failed** (`if: ${{ !cancelled() && steps.build.outcome ==
  'success' }}` on each): give a new browser step the same `if:`, or one failure hides how the rest went (v0.23.0's
  `sketchdbl` failure skipped three suites, v0.23.1's five).
- **A browser test that makes the kernel fall runs in the whole browser** (`channel: "chromium"`, as `tests/apps.mjs` does): Playwright's cut-down headless one goes down with any read outside a WebAssembly
  memory, in 156 and 159 alike, where Chrome itself carries on.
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
