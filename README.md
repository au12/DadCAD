<p align="center"><img src="assets/icon.png" width="112" alt="DadCAD icon"></p>

<h1 align="center">DadCAD</h1>

<p align="center"><b>Dads, Moms, anyone can easily take an idea from thought to a physical 3D print in record time.
<br><br>
Toddler in your arms, no problem DadCAD works on your phone. Phones dead? Any laptop, desktop, tablet, or smart toaster with a web browser can run it anywhere you're at.</b><br><br>
Self-hosted · Caches for full offline use · Phone, tablet and desktop · So easy, even your dad could use it</p>

<p align="center">
  <img src="docs/screenshots/desktop-model.png" width="100%" alt="DadCAD on desktop: a filleted, shelled parts bin with engraved text, an M16 bolt and a tapped nut, with the feature timeline along the bottom">
</p>

<p align="center">
  <img src="docs/screenshots/mobile-model.png" width="24%" alt="DadCAD on a phone: model view with the selection action bar">
  <img src="docs/screenshots/mobile-sketch.png" width="24%" alt="DadCAD on a phone: sketching a rectangle, with the tool's name in the top bar and its width and height at the top of the view">
  <img src="docs/screenshots/mobile-extrude.png" width="24%" alt="DadCAD on a phone: Extrude open, its name in the top bar with Parameters and Confirm, and the distance on a tag by the drag arrow">
  <img src="docs/screenshots/mobile-model-dark.png" width="24%" alt="DadCAD on a phone in dark mode">
</p>

<p align="center">
  <img src="docs/screenshots/mobile-move.png" width="24%" alt="Move on a phone: a dot at the part's middle with X, Y and Z arrows, each with its value in a tag">
  <img src="docs/screenshots/mobile-rotate.png" width="24%" alt="Rotate on a phone: the arrows give way to one curved arrow lying in the turning plane, the dot becomes a red X back to the arrows, with buttons to pick the axis">
  <img src="docs/screenshots/mobile-keypad.png" width="24%" alt="The number keypad on a phone: tapping Push/Pull's value opens DadCAD's own keypad along the bottom, with units, sums and a big check key">
  <img src="docs/screenshots/mobile-sketch-fillet.png" width="24%" alt="Sketch fillet on a phone: tap a corner, enter the radius, see the preview">
</p>
<p align="center">
  <img src="docs/screenshots/desktop-tool.png" width="100%" alt="A tool on desktop: placing a cylinder on a plate, with its sizes on the model, the move dot at its middle and Parameters in a card on the right">
</p>

<p align="center">
  <img src="docs/screenshots/desktop-print-check.png" width="49%" alt="Print check: a T-shaped bracket with the overhangs under its arms shaded red, and the best orientations listed">
  <img src="docs/screenshots/desktop-generators.png" width="49%" alt="Generators: a print-in-place hinge, a diamond-knurled knob, a herringbone gear and a snap-fit hook">
</p>
<p align="center">
  <img src="docs/screenshots/desktop-drag-arrows.png" width="100%" alt="Drag arrows: pulling the arrow at the bottom of an extrude cut deepens the pocket, with the depth on a tag by the arrow">
</p>
<p align="center">
  <img src="docs/screenshots/desktop-tutorial.png" width="74%" alt="A tutorial on desktop: the card asks for the four upright corner edges of a mounting plate, with numbered spots on the edges still to pick">
  <img src="docs/screenshots/mobile-tutorial.png" width="24%" alt="A tutorial on a phone: numbered spots show where to tap to draw a centred rectangle">
</p>
<p align="center">
  <img src="docs/screenshots/desktop-make-a.png" width="74%" alt="Templates: a project enclosure with screw posts and a screw-down lid, with its sizes ready to change in the side panel">
  <img src="docs/screenshots/mobile-photo-trace.png" width="24%" alt="Tracing a photo on a phone: tapping the corners of the sheet of paper the part lies on, with a magnifier under the finger">
</p>

---

## Why DadCAD

Free time shrinks fast once kids show up. The part you need is usually simple — a spacer, a hook, a knob, a battery-door replacement — but firing up a full desktop CAD suite, waiting for it to sign in, update and load means it doesn't get done.

DadCAD is the opposite:

- **Grab whatever device is closest.** Phone, tablet, laptop, desktop — same app, same projects. Install it as an app (PWA) or just open the URL.
- **Fast to a printable part.** Tap two corners, type `40` ↹ `20` ↵, tap **Extrude**, export 3MF. That's a part. Or tap **Templates** for a ready-made box with lid, enclosure, spacer, bracket, wall hook, knob or cable clip and just change its sizes.
- **Grab it and pull.** Every size has a blue arrow on the model while you edit — drag it to resize live, let go and the box for that value is ready for an exact number.
- **Actually parametric.** Sketch constraints, dimensions, a feature timeline you can edit and roll back, and named variables (`wall = 2.4`, then type `wall*2` into any size).
- **Powerful where it counts for printing.** Fillets, chamfers, shells, push/pull, drafts, sweeps and lofts, real ISO / UNC / UNF threads with print clearance, knurling, gears, print-in-place hinges, snap-fits, holes with counterbores/countersinks, text emboss/engrave, patterns, mirror, split, booleans — and a print check that shows overhangs and picks the best way up.
- **Yours.** One Docker container on your own server. Projects live as plain JSON files in a folder you control. No account, no subscription, no telemetry.
- **Works offline.** After the first visit everything — including the 22 MB OpenCascade geometry kernel — is cached on the device. Model on a plane, in the garage with no Wi-Fi, or at the in-laws'. Changes sync back to your server when it's reachable again.

What it deliberately leaves out: rendering, simulation/stress analysis, CAM, sheet metal, drawings, cloud collaboration. If you need those, you need Fusion. If you need a quick 3D model in less time than it takes Fusion to boot to a blank document, you need DadCAD.

---

## Features

### Sketching (built for thumbs first)
- **Drawing tools:** line (chained), 2-corner rectangle, center rectangle, circle, 3-point arc, spline (a smooth curve through the points you tap — open or closed), polygon (any number of sides), slot, point, dimension, trim, construction geometry.
- **Trace a photo:** take a picture of the part (on a phone, right from the sketch) and it lies under the sketch. Set its real size with two points on a ruler, or lay the part on a sheet of paper and tap the four corners — DadCAD straightens the camera angle and sets the scale in one go. A magnifier follows your finger so every point lands exactly. Then trace over it with lines, arcs and splines.
- **Editing tools:**
  - **Trim** — tap a piece of a line, arc, circle or spline to cut it back to the nearest crossings. Trimmed splines stay exactly on the original curve, and cut ends stay on the lines that cut them when you reshape it.
  - **Fillet** — tap a corner where two lines meet, type the radius (preview shows as you type). Tangency and the radius dimension are added for you.
  - **Offset** — tap any line, arc, circle or spline and the whole connected outline is offset (outward for closed shapes, *Flip side* for the other way). Lines stay parallel, arcs concentric, smooth joints stay tangent; splines get a close-fitting parallel copy.
  - **Mirror** — tap shapes (taps pick whole outlines), then the line or axis to mirror across. Copies are tied with symmetry constraints, so they follow the originals.
  - **Pattern** — repeat shapes in a row (count, spacing, angle) or around a centre you tap (count, total angle). Copies keep the originals' shape relations.
  - **Project** — tap a model edge, or a face to bring in its whole outline, as fixed purple reference geometry you can snap to, dimension from and extrude.
- **Precise placement:** press to drop the start point and keep your finger down to slide it around — a live X/Y readout shows exactly where it lands (with snapping) until you let go.
- **Configurable snapping (Settings → Snapping):** one switch turns it all on or off, and you pick exactly what to snap to: endpoints, centres, midpoints, lines & curves, origin, axes, horizontal/vertical, and the grid (auto step that follows zoom, or a fixed 0.1 / 0.5 / 1 / 5 / 10 mm or 1/64–1/4" step). The same grid steps the drag arrows and places holes, text and shapes on faces. Remembered on each device.
- **Auto-constraints while you draw:** shared points, horizontal/vertical, midpoint and on-curve constraints are added for you.
- **Size it as you go:** after the last tap the shape waits for you — the size box at the top is already selected (the phone keyboard pops up) so you can type the exact numbers. The preview updates as you type; **Enter** or **✓** finishes the shape with those dimensions locked in, **Esc**/Cancel throws it away. Don't care about exact sizes? Just tap where the next shape starts — the pending one is kept as drawn.
- **Constraints:** coincident, horizontal, vertical, parallel, perpendicular, equal, tangent, concentric, midpoint, point-on-curve, symmetric, lock. Select geometry and the applicable constraints appear as buttons.
- **Dimensions:** length, horizontal / vertical / aligned distance, point-to-line, radius, diameter, angle. Tap a dimension to edit it. Values can be expressions and variables (`len/4`, `3/8in`, `bolt_d + 0.4`).
- **Real constraint solver:** FreeCAD's *planegcs* compiled to WebAssembly. Drag points and everything that's constrained follows.
- **Profiles detected automatically:** overlapping shapes, crossing lines and nested holes become separate tappable regions. A circle inside a rectangle is a hole by default.
- **Sketch on any flat face** or on the origin planes. A sketch on a face moves with that face when an earlier step changes.
- **Projected edges stay linked:** project a model edge or face into a sketch and it follows when the model changes — and so does everything you've tied to it. If its source disappears, the edges turn dashed red and keep their last position until you unlink or re-project.

### Modeling
| Create | Modify | Inspect |
|---|---|---|
| Extrude (one side / symmetric / two sides, new · join · cut · intersect) | Fillet: edges, **every edge of a face, or a whole body in one pick** | Measure (distance, diameters, lengths, areas, angles) |
| Revolve (sketch axes or any sketch line) | Chamfer (same picks as Fillet) | Section view (live slider, cut area, caps hatched in each body's colour) |
| **Sweep** a closed profile (holes included) along a path sketch (lines, arcs, splines) or along edges of the part | **Push/Pull** flat faces in or out | Mass & Size (volume, area, bounding box, centre of mass, **print weight by material**) |
| **Loft** between shapes in two or more sketches (smooth or ruled) | **Draft** walls a few degrees (base or top keeps its size) | Overlap check between bodies (interference) |
| Box, cylinder, tube, sphere, cone, torus, prism, wedge | Shell (pick open faces) | **Print Check**: overhang shading, bed contact, best orientation, lay flat |
| | **Teardrop** sideways holes (pointed or flat-topped roof) | **Avoid supports**: every spot that would need support, with a fix for each |
| | | **Print-in-place gaps**: bodies closer than a chosen gap, faces to open up |
| Hole: simple / counterbore / countersink / **heat-set insert** / **nut trap**, depth or through, **tapped**, **fit** (press · snug · sliding · loose) | **Knurl** knobs and thumb screws (diamond or straight) | |
| **Thread** any shaft or hole: metric, UNC, UNF or custom pitch | Move / rotate / copy | |
| **Gear**: involute spur, helical or herringbone, with bore and print backlash | Linear & grid pattern, circular pattern | |
| **Hinge**: print-in-place, captive pin, countersunk screw holes | Mirror (with join) | |
| **Snap-fit** cantilever hook with a strain check for your material | Combine (join / cut / intersect bodies) | |
| Text emboss / engrave: multi-line, any flat face **or wrapped round a cylinder** (outside, or inside a bore), letter height = cap height | **Split Body** by a plane (print big parts in pieces) | |
| Import STEP, or **STL / 3MF / OBJ rebuilt into an editable solid** | Delete body (non-destructive, it's in the timeline) | |
| | **Split Face** along a sketch's lines (then push/pull just that area) | |

### Threads that actually screw together
- Pick a round face and DadCAD works out whether it's a **shaft (external thread) or a hole (internal thread)** and **suggests the size** from the diameter (a Ø10 shaft → M10×1.5; a Ø6.65 hole → internal M8×1.25). Holes are re-cut to the thread's major diameter so a real bolt screws in.
- Full ISO metric coarse + fine table, UNC and UNF from #2 up to 1½", or any custom major diameter/pitch.
- **Print clearance** (default 0.15 mm per side) shrinks external threads and grows internal ones so printed parts thread together. Bump it to 0.2–0.25 mm for a looser FDM fit; drop it to 0.05–0.1 for resin.
- Threads are true B-rep geometry (an exact twisted extrusion of the ISO 68-1 / UTS basic profile), so they survive booleans and export to STEP.
- **Quick to model with, for real:** threads are glued into the shaft and meshed directly, results are kept between sessions, and undo / redo reuse what was already built — so threaded and knurled parts stay responsive, even on a phone. For the very lightest view there's also *Settings → Threads & knurling in the view → Quick look*, which draws them as lines on a plain surface (exports always get the real thing).
- Tapped holes in the **Hole** tool, left-hand threads, partial-length threads with a start offset.

> Tip: for heat-set inserts pick **Hole → Insert** and the size (M2–M6): the hole is sized for standard CNC Kitchen / ruthex inserts, flat-bottomed and a millimetre deeper than the insert. **Nut trap** sinks a hex pocket for an ISO nut over its bolt hole. For self-tapping screws, use a plain hole at the size shown in the Hole panel's note.

### Ready for the printer
- **Print check** (Inspect → Print check, or `P`): surfaces that would need support are shaded amber→red, faces sitting on the bed teal. Set the steepest overhang your printer handles (30–75°) and read off overhang area, bed contact, height and footprint, plus a brim hint when the first layer is small.
- **Avoid supports** (Inspect → Avoid supports, or from Print check) lists every spot that would need support as the part sits, each with its fix: sideways holes get a **teardrop** roof, a ledge sticking out from a wall is **filled underneath at 45°**, and the bottom outline gets a small **elephant's-foot chamfer**. Apply them one at a time or all at once — each goes into the timeline as an ordinary step. Bridges up to 10 mm are left alone; curved undersides point you to the orientation tools.
- **Print-in-place gaps** (Inspect): for hinges, chains and anything printed already assembled — pick the smallest gap your printer manages (0.2–0.6 mm) and every pair of bodies closer than that is listed, with the faces to open up painted red (the bodies turn see-through so the inside faces show). Pair it with **Hole → Fit** (press / snug / sliding / loose), which adds the right room to a hole for what goes in it.
- **Find best orientation** ranks the ways up by least support, then most bed contact, then lowest height. **Lay flat on a face** turns a body so the face you tap sits on the bed. Either one becomes a *Print orientation* step in the timeline — undo it or edit the angle any time — and sets the part exactly on Z = 0.
- **Gears** mesh when they share a module: the panel shows pitch and outside diameter and the centre distance rule. Herringbone and helical teeth print quieter and stronger.
- **Hinges** print flat and already assembled: leaf A carries the pin, leaf B's knuckles ride on it with your clearance (0.3–0.4 mm frees up on most printers).
- **Snap-fits** tell you how far the beam bends going in and whether that's OK for the part's material (PLA ≈ 2 %, PETG ≈ 4 %, ABS/ASA ≈ 5 %, nylon ≈ 8 %).
- **Knurling** at 1.2–2 mm pitch and 0.4–0.6 mm depth prints crisply with a 0.4 mm nozzle. Diamond knurls are exact pyramids, so they export cleanly to STEP — they take a few seconds to compute.

### Parametric everything
- **Timeline** along the bottom: tap any step to edit it, long-press (or right-click) to rename, suppress, delete or **roll back to here** and insert new features earlier. Tap a dot between two steps (or drag the marigold slider) to step back through your history; while it's rolled back, undo and redo become **◀ ▶** (or press ← →) to step the slider one place at a time, and the small **⏭ button** at the timeline's right end brings every step back in one tap.
- **Variables** (Settings → Variables): give a size a name once (`wall`, `bolt_d`, `len`), then type that name into any size box or sketch dimension instead of a number. Change the variable and every size that uses it follows.
- **Expressions everywhere:** `25.4*2`, `3/8in`, `1in + 2mm`, `sqrt(2)*10`, `wall*2`. Bare numbers are in the part's units.
- **Undo / redo** for everything — big buttons at the bottom left of the view, or Ctrl/Cmd+Z, Ctrl/Cmd+Y. On a part you've just opened, Undo takes steps off the end of the timeline (and Redo puts them back).

### Simple assemblies
- Every solid is a **body** with its own name and colour. Group bodies into **components** (Bodies & Sketches panel) and show/hide them together.
- **See-through bodies**: make any body see-through (its menu, or the button beside it in Bodies & Sketches) to look at what's inside or behind it, or press `X` for **X-ray** of everything. Taps go through a see-through body to what's inside.
- Move/rotate/copy bodies, pattern and mirror them, check for **overlaps** between parts before you print. Where two bodies share a face, it's drawn in **zebra stripes** of both colours so you can see where each one ends.
- **3MF export keeps every body as its own object** (with its colour), so your slicer gets a ready-to-arrange multi-part plate.

### Files
- **Export:** 3MF (best for slicers), STL (binary), STEP (exact geometry for Fusion/FreeCAD/Onshape/SolidWorks), and `.dadcad` (the full editable project). Mesh quality: draft / normal / fine.
- **Import:** STEP/STP (exact B-rep), STL / 3MF / OBJ meshes (rebuilt into editable solids — see below; each 3MF object becomes its own body), and `.dadcad` projects. **Your parts → Open STL / 3MF / OBJ / STEP…** opens a file as a new part; *Create → Import* adds it to the part you're in.

### Meshes become editable parts
Import an STL, 3MF or OBJ — a part someone shared, an old print, a download — and DadCAD **reverse-engineers it into a real solid** on the way in. There's nothing to set: you see its progress, then what came of it.

<p align="center">
  <img src="docs/screenshots/desktop-mesh-import.png" width="72%" alt="Importing an STL on desktop: the bracket rebuilt as a solid, with a summary of 8 faces, 3 fillets, 1 chamfer and 3 holes, which are now steps on the timeline">
  <img src="docs/screenshots/mobile-mesh-import.png" width="24%" alt="Importing a downloaded printer part on a phone: rebuilt as an editable solid with its fillet, chamfers and countersunk holes as steps">
</p>
- **Real faces, not triangles.** The flat, round, conical, ball and doughnut-shaped faces are found in the mesh and rebuilt exactly, so you can tap a face to push/pull it, sketch on it, drill it or measure it.
- **Fillets, chamfers, holes and threads come back as steps.** Rounded and bevelled edges are taken off the solid and put back as *Fillet* and *Chamfer* steps (one per size); plain, counterbored and countersunk holes — through, flat-bottomed or drill-pointed — become *Hole* steps (identical holes on one face share a step); threads become *Thread* steps, matched to the closest standard size (ISO coarse/fine, UNC, UNF) with the print clearance they were made with — just as if made with the Thread tool. Tap one to change its size, or delete it to take it off.
- **It always matches the mesh.** Before anything goes into your timeline, DadCAD puts the steps back on with its own engine and checks the result against the mesh's volume. Anything that wouldn't go back on cleanly stays part of the solid instead.
- **Small repairs on the way:** gaps in the mesh are closed, flipped triangles turned round, paper-thin leftovers dropped, and hollow insides kept as cavities.
- **Sculpted or scanned shapes stay meshes** (there's nothing flat or round to find); so do meshes that are mostly fine freeform detail. You can still move, cut, combine and print them. **Keep as mesh instead** on the summary does the same for any import.
- Exported from CAD works best: the vertices of a CAD export sit exactly on the real surfaces, coarse or fine. The recognition engine is a TypeScript port of [Unfacet](https://github.com/au12/unfacet), extended with the feature recognition, and runs on your device, offline.
- **Thumbnails:** every part gets a clean ¾-view product shot in the parts grid, refreshed as you work, and exported 3MF files carry it too, so slicers and file browsers show what's inside.
- **Storage:** every part autosaves to the device (IndexedDB) and syncs to the server in the background. The cloud icon in the top bar shows the status — tap it to save right now.

### Share a part
- **File → Share link** makes a link anyone can open — on a phone, without an account or your password. They get a view-only DadCAD: orbit, measure, section, print check, download STL/3MF/STEP, or **Copy to my parts** to edit their own copy. They can't change yours.
- The link always shows your **latest saved version**. **Stop sharing** turns it off for good; deleting the part does too.
- Needs your DadCAD server (links are stored in `/data/shares.json`).

### Made for real life
- **Touch-first, mouse-perfect.** One finger orbits (or draws in a sketch), two fingers pan and pinch-zoom, long-press a body for its menu. On desktop: left-drag orbit, right/middle-drag pan, wheel zoom to cursor, full keyboard shortcuts.
- **Large, legible controls** (Atkinson Hyperlegible, built for low-vision readability) and big tap targets.
- **Light and dark themes** that follow your device, and **four sizes for buttons and text** (Settings → Size of buttons & text: Compact, Normal, Large, Extra large) — the 3D view stays as it is.
- **Command search**: press `S` (or Ctrl/⌘+K, or `/` anywhere), or tap the magnifier at the top right, and type what you want — "fillet", "round", "bevel", "stl", "x-ray". Every tool, view and setting is there, with its menu path and shortcut; Enter runs the top one.
- **View cube**, fit-all, perspective/orthographic camera.
- **Selection-aware action bar**: tap a flat face → *Sketch / Push/Pull / Hole / Text / Add shape*; tap a round face → *Thread / Knurl / Text / Teardrop*; tap edges → *Fillet / Chamfer*; faces → *Shell / Draft / Round edges / Bevel edges*.
- **Body menu**: tap a body in *Bodies & Sketches*, long-press it in the view, or right-click it on desktop → *Move / Copy, Pattern, Mirror, Hide, See-through, Round all edges, Bevel all edges, Rename, Mass & Size, Delete*.
- **Sketch menu**: long-press a sketch's shape or line in the view, or right-click it on desktop → *Edit sketch, Extrude, Revolve, Hide, Rename, Delete sketch*. Or pick it and press `Delete`.

---

## Install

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

### Never used CAD? Take a tutorial
Tap **Tutorial** on the "What are we making?" page (or **File → Tutorials**). Three guided walk-throughs each make one real, printable part from scratch — **Basics** (a keyring tag, ~5 min), **Basics + intermediate** (a mounting plate, ~12 min) and **Everything** (a desk organiser, ~20 min). A card says what to do, a ring points at the button to tap and numbered spots show where to tap on the model. It checks your work as you go, tells you how to fix anything that's gone a different way, and **Do it for me** does any step for you.

### Your first part in 60 seconds
1. Tap **Sketch** and tap the floor plane (or any flat face).
2. The **Rectangle** tool is ready. Tap one corner (hold and slide to fine-tune it), then the other. Tap the size at the top and key in the width, tap **H** and key in the height, then **✓** (on a computer just type: width, `Tab`, height, `Enter`).
3. Draw a **Circle** inside it if you want a hole. It's a hole automatically.
4. Tap **Finish**, then **Extrude** in the action bar. Drag the arrow, or tap its value and key in the distance. Tap **Confirm**.
5. Tap an edge → **Fillet**. Tap the top face → **Hole**. Tap a round face → **Thread**.
6. **File → Export → 3MF** and send it to your slicer.

### Working with a tool
While a tool is open the top bar is its bar: the red **✕** cancels, the tool's name is in the middle (hold it to see what the tool does), the **sliders** button opens its Parameters and **Confirm** applies it. The banner under the bar says what to tap next, or what's wrong.

- **Sizes are on the model.** Each arrow shows its value in a tag — drag the arrow, or tap the tag to key in a number.
- **Position and rotation** use a dot with X, Y and Z arrows: drag an arrow to slide along it, drag the dot to slide on the plane, and tap the dot (it's the rotate button) to turn with one curved arrow lying in the plane it turns in, coloured for its axis, with that circle and the axis itself drawn in 3D — the dot then becomes a red ✕ back to the arrows. The arrows are drawn as they really lie in space: shorter the more they point into or out of the screen, darker pointing away, fading out when end-on. In Move the arrows are always out; in other tools only a small move dot shows until you tap it, and then **Confirm** (or Enter) keeps the move and **✕** (or Esc) puts it back.
- **Picks** (edges, faces, bodies, shapes) are listed under the **Selections** button beside Bodies & Sketches, where you can remove or clear them.
- **Numbers go in with DadCAD's keypad**, everywhere: sums (`40/2`), units (`3/8in`), brackets and your variables are keys. ✓ applies, ✕ puts the old value back, ⌨ swaps to the device keyboard. With a real keyboard, just type.

### Gestures & shortcuts

| | Touch | Mouse / keyboard |
|---|---|---|
| Orbit | one-finger drag | left-drag |
| Pan | two-finger drag | right- or middle-drag, Shift+drag |
| Zoom | pinch | wheel (zooms to cursor), trackpad pinch |
| Select | tap (taps add to the selection) | click (Shift/Ctrl adds) |
| Body menu | long-press a body, or tap it in Bodies & Sketches | right-click a body, or click it in Bodies & Sketches |
| Sketch menu (edit, extrude, hide, rename, delete) | long-press a sketch's shape or line | right-click a sketch's shape or line |
| Feature menu (timeline) | long-press a step | right-click a step |
| Views | view cube | `0` iso · `1` front · `3` right · `7` top · `Shift+F` fit |

**Anywhere:** `Ctrl/⌘+K` or `/` command search.

**Model mode:** `S` search · `K` sketch · `X` X-ray · `E` extrude · `R` revolve · `Q` push/pull · `F` fillet · `C` chamfer · `H` hole · `T` thread · `M` measure · `P` print check · `Del` delete what's selected (bodies, or the sketches of selected shapes and lines) · `Esc` clear/cancel · `Ctrl+Z / Ctrl+Y` undo/redo · `Ctrl+S` save now.

**Sketch mode:** `L` line · `R` rectangle · `C` circle · `A` arc · `P` polygon · `O` slot · `D` dimension · `T` trim · `F` fillet · `M` mirror · `S` select · `X` construction toggle · after the last click the size box is ready — type, `Tab` between fields · `Enter` finish the shape · `Esc` cancel the pending shape / end a line chain / back to select · `Del` delete selection.

### Units
Each part is millimetres or inches (Settings → default units for new parts). Units lock once a part has features so nothing changes size underneath you — but you can always type explicit units: `3/8in`, `12mm`, `1ft`. Thread sizes and print clearances are always in millimetres.

---

## How it works

```
┌───────────────────────────── browser / PWA ──────────────────────────────┐
│  UI (TypeScript, no framework)        Three.js viewport, touch gestures  │
│  Sketcher ── planegcs (WASM)          IndexedDB autosave ↔ /api sync     │
│        │ document JSON (feature timeline)                                 │
│        ▼                                                                  │
│  Web Worker: geometry engine ── replicad ── OpenCascade (22 MB WASM)      │
│   • re-evaluates only what changed (per-feature cache)                    │
│   • returns meshes + face/edge maps for picking                           │
└──────────────────────────────────────────────────────────────────────────┘
                      │  HTTPS (only for sync)
┌─────────────── Docker: node server.mjs (zero dependencies) ──────────────┐
│  static files (pre-compressed brotli/gzip) · /api/projects · /data        │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Geometry:** [OpenCascade](https://dev.opencascade.org/) via [replicad](https://replicad.xyz/) — the same industrial B-rep kernel behind FreeCAD, so fillets, booleans and STEP export are exact, not mesh approximations.
- **Sketch solver:** [planegcs](https://github.com/Salusoft89/planegcs), FreeCAD's constraint solver compiled to WebAssembly. It runs on the UI thread so dragging is instant, and in the worker when parameters change.
- **Everything runs on your device.** The server just stores files and serves the app; all modeling happens client-side, so a Raspberry Pi can host it.
- **Feature references** (which edge you filleted, which face you shelled) are stored as points on the geometry and re-matched after upstream edits. If something moves a long way, the feature shows a warning and you re-pick.
- **Project format:** `.dadcad` is plain, human-readable JSON — easy to back up, diff and script.

### API
| Method | Path | |
|---|---|---|
| `GET` | `/api/health` | `{ ok, version }` |
| `GET` | `/api/projects` | list: id, name, modified, thumbnail |
| `GET` | `/api/projects/:id` | the project JSON |
| `PUT` | `/api/projects/:id` | save (rejects older copies with `409`) |
| `DELETE` | `/api/projects/:id` | moves the file to `/data/trash` (and turns off its share links) |
| `GET` / `POST` / `DELETE` | `/api/projects/:id/share` | the part's share token / make one / turn sharing off |
| `GET` | `/api/shared/:token` | the shared part, read-only — **no auth** |

---

## Development

```bash
npm install
npm run dev          # Vite dev server on :5173 (proxies /api to :3000)
node server/server.mjs   # in another terminal, for sync
npm run build        # type-check, bundle, pre-compress into dist/
npm start            # serve dist/ + API on :3000
```

Screenshots in this README are generated by `node scripts/screenshots.mjs` (needs `npx playwright install chromium` and a running server).

**Repo layout**

```
src/core/       document model, expressions & units, sketch solver bridge, profile detection, thread tables
src/kernel/     OpenCascade engine (feature evaluation, threads, queries), part generators + Web Worker + RPC client
src/sketcher/   the touch-first sketcher and its editing operations (fillet, offset, mirror, pattern, project)
src/view/       Three.js viewport, picking, view cube, section caps, print analysis
src/ui/         feature definitions & forms, icons, DOM helpers
src/storage/    IndexedDB + server sync
src/io/         STL / 3MF writers, 3MF reader
server/         zero-dependency Node server + build-time pre-compression
unraid/         Unraid container template
.github/        CI: builds the image (amd64 + arm64) and publishes to GHCR
```

---

## Honest limitations

- **Edge/face references are geometric, not topological.** Big upstream changes can make a fillet or shell lose its selection; DadCAD warns you and you re-pick.
- **Threads are heavy geometry.** A thread takes 1–5 s to build on a laptop (longer on a phone) and fine STL export of long threads can be large. They're cached, so it only happens when something upstream changes.
- **Linked projections match by position and type.** If an upstream change turns the edge you projected into a different kind of curve (or removes it), the link is marked broken rather than guessed — re-project it.
- **Sketch offsets and patterns aren't linked to a single driving value.** Offsets stay parallel/concentric/tangent to the original and pattern copies keep their shape, but changing the original's size doesn't resize the copies' spacing.
- **Diamond knurls and herringbone gears take a few seconds** to compute (they're cached like threads).
- **Assemblies are "bodies + components"**, not jointed mechanisms.
- **Imported meshes:** only analytic faces (planes, cylinders, cones, balls, tori) and ISO-style threads are recognised; freeform areas (text, sculpted detail) stay as small flat facets, and meshes that are mostly freeform stay meshes. Fillets and chamfers come back as steps only when they're constant-size and equal-distance, holes only when they open onto flat faces. Big meshes take a while (tens of seconds for ~100k triangles on a laptop, more on a phone).
- **Sync is last-write-wins per part.** Editing the same part on two devices while both are offline keeps whichever saved last.

## Roadmap

What's next, what's been deliberately put off (and why), and what has shipped: see **[ROADMAP.md](ROADMAP.md)**.

---

## Credits & licenses

DadCAD is released under the **MIT License** (see [LICENSE](LICENSE)). It stands on the shoulders of:

- [OpenCascade Technology](https://dev.opencascade.org/) — LGPL-2.1 with exception (via `replicad-opencascadejs`, LGPL-2.1)
- [replicad](https://github.com/sgenoud/replicad) — MIT
- [planegcs](https://github.com/Salusoft89/planegcs) (from FreeCAD) — LGPL-2.0-or-later
- [three.js](https://threejs.org/) — MIT
- [idb-keyval](https://github.com/jakearchibald/idb-keyval) — Apache-2.0 · [fflate](https://github.com/101arrowz/fflate) — MIT · [Clipper](https://github.com/junmer/clipper-lib) (Angus Johnson, JS port by Timo) — Boost Software License 1.0
- [Atkinson Hyperlegible](https://brailleinstitute.org/freefont) — SIL OFL 1.1 · Roboto (text tool) — OFL/Apache-2.0

The LGPL components are shipped unmodified as separate WebAssembly modules and can be swapped out.

<p align="center"><i>Built during nap times. Tested by a toddler who presses every button.</i></p>
