# The geometry kernel

DadCAD's modelling engine (`src/kernel/engine.ts` and its helpers) builds every part through one interface,
`src/kernel/geom/api.ts`. A **backend** implements it on a real B-rep kernel. Swapping kernels means writing a backend,
not touching the engine.

| Backend | Where | Kernel | Status |
|---|---|---|---|
| `wasmlib` | `src/kernel/geom/wasmlib/` | NVIDIA's SMLib built from source as [WASMLib](https://github.com/au12/WASMLib) (WASM) | **In use** since v0.16.0 (the app's worker, all tests by default) |
| `occt` | `src/kernel/geom/occt/` | OpenCascade 7 via replicad + opencascade.js (WASM) | Tests (`DADCAD_KERNEL=occt`) and benchmarks only. The app's kernel until v0.15, and loaded for imports until v0.16.4 |
| `occtwasm` | `src/kernel/geom/occtwasm/` | OpenCascade 8 via [occt-wasm](https://github.com/andymai/occt-wasm) (WASM) | Tests and benchmarks only |
| `smlib` | `src/kernel/geom/smlib/` | NVIDIA's SMLib via [smlibwasm](https://www.npmjs.com/package/@classcad/smlibwasm) (WASM) | Reference: tests and benchmarks only |

OpenCascade 7 and 8 and smlibwasm are dev dependencies: nothing of theirs is bundled into the app.

## The interface

- **Opaque handles**: `Shape` (a body, compound or drawn lines), `Face`, `Edge`, `Wire`, `Vertex`, and `Profile` for 2D
  regions. Points are plain `[x, y, z]` tuples; nothing from a kernel library leaks through.
- **Kernel-level operations** on `K` (`import { K } from "./geom"`): primitives, curves, 2D profiles, loft, sweep,
  prism, many-tool booleans, section, imprint, unify, offset, draft, distances, STEP / BRep / STL I/O.
- **Questions the engine asks of faces and edges are semantic**, not kernel-shaped: `face.surface()` says
  "cylinder, this axis, this radius, *internal* (a hole), running from here to here along the axis" instead of
  handing out an OpenCascade adaptor and UV parameters.
- **Contract** (checked for every backend by `tests/kernel.test.ts`): booleans and queries leave inputs alone;
  transforms may use up the shape they're called on (`clone()` first); face and edge order is stable; type names are
  OpenCascade's spellings (`"CYLINDRE"`, `"BSPLINE_SURFACE"`, `"LINE"`…) because documents store them.
- **The boundary is enforced**: `tests/kernel.test.ts` fails if anything outside a backend imports a kernel library,
  or if anything the app runs reaches one of the comparison backends.

Mesh import's B-rep **reconstruction** (`src/mesh2solid/brep.ts`) gives each face as NURBS data — a fitted plane,
cylinder, cone, ball or torus, or a fitted patch, bounded by curves through the mesh's edges (`geom/nurbs.ts`) — and
the WASMLib backend's `facesToBody` makes and stitches them (WASMLib's `brepFromFaces`, the same call the STEP reader
uses). Working out the steps that made a part (`rebuild.ts`: cross-sections, layers, pockets, turned profiles) goes
through `K` like the engine.

### Picking a backend

The worker calls `useKernel(await loadWasmlib(url))` once at start-up (`src/kernel/worker.ts`), and so does mesh
import's worker. Tests and benchmarks load others by name (`tests/kernels.ts`):

```bash
npm test                                   # WASMLib (the app's)
DADCAD_KERNEL=occt npm test                # the same engine tests on OpenCascade 7 (or occtwasm, smlib)
node bench/run.mjs --runs 3                # all four on DadCAD parts → bench/results.json
node bench/run.mjs --kernels occt,wasmlib  # just some
```

## Four kernels compared — results (November 2026)

All four compiled to WebAssembly, in the same Node 22 process DadCAD's tests use, building the same documents through
the same engine: **OCCT 7** (opencascade.js, the app's), **OCCT 8** (occt-wasm 5.16), **WASMLib** (SMLib from usd-brep
1.0.1, built from source for this comparison) and **smlibwasm** (SMLib as packaged by ClassCAD, the earlier
candidate). Median of 3 cold builds per part, kernels alternated, full detail (real threads and knurls), on a 2-core
machine whose run-to-run spread is ±15–20%: compare within a row, and read anything under ~1.3× as level. Raw
numbers: `bench/results.json` (last run 8 November 2026, after WASMLib gained its screw sweep — see
[Closing WASMLib's gaps](#closing-wasmlibs-gaps-november-2026)).

### Does it work?

| | OCCT 7 | OCCT 8 | WASMLib | smlibwasm |
|---|---:|---:|---:|---:|
| Engine tests outside mesh import (220) | 220 | 219 | **220** | 220 |
| Kernel contract checks (15) | 15 | 15 | 15 | 15 |
| Benchmark parts built valid and closed (12) | 12 | 12 | 12 | 12 |
| Mesh import (21; its reconstruction is OpenCascade-built) | 21 | 17 | — (21 since v0.16.0: results brought across) | — |
| STEP export / import | ✓ / ✓ | ✓ / ✓ | ✓ (WASMLib's own writer) / ✗ (✓ since v0.16.0: DadCAD's reader) | ✓ / ✓ |

**Every kernel builds every part, and the volumes agree** — to the last digit on everything but threads (within 0.2%:
the thread solids are the same, but OCCT 7's volume, replicad's quick integration with no tolerance, reads about 0.16%
high on a thread's twisted surface — 1 175.42 mm³ against 1 173.49 mm³ on the M8 bolt — where OCCT 8 integrates to a
tolerance) and the shelled box, where both SMLib builds round the inside corners (25 faces vs 22, −0.52% — arguably
better for printing).

OCCT 8's one failure is a shell that needs OpenCascade's self-intersection pass for rounded offsets, which occt-wasm's
facade doesn't expose. Its mesh-import failures are the OpenCascade-built reconstruction, which reads shapes through
replicad; the two SMLib backends can't run that step at all.

What each backend had to build from what its kernel offers (`src/kernel/geom/<backend>`):

- **WASMLib**: SMLib has no two-distance chamfer (a wedge is cut off a straight edge between flat faces), no draft of
  existing faces (a prism drafted about a cap is rebuilt as a tapered extrusion — the cases DadCAD's draft and
  support slopes need), no imprint (the face is taken out, split along the projected line and sewn back), no bevel
  join for 2D offsets (mitred, tips cut), no twisted extrusion (WASMLib's own screw sweep: one B-spline face per
  profile curve, its control points' helices fitted within 2e-4 mm, its volume exact — see *Closing WASMLib's gaps*
  below), no STEP writer (WASMLib has its own), no STEP import, no mesh → B-rep conversion (one face per
  triangle, sewn: fine for a few thousand). It also works round four SM_API quirks found on the way: a list union
  (`SmApiMergeBreps`) drops pieces of disjoint tools (WASMLib's `mergeDisjoint` doesn't, but one boolean with every
  tool measured slower than one at a time, so many-tool booleans still run one tool at a time); `SmApiCut` leaves
  the cut open (splits intersect with a half-space box instead); a fillet set holding one tangent edge fails as a
  whole (tangent edges and seams are dropped, as OpenCascade ignores them); exact volumes are slow on big B-spline
  faces (asked to 1e-3, which in practice lands within ~1e-6).
- **OCCT 8** (occt-wasm's facade, ~250 functions over shape ids): edge continuity, seams and closest points are
  worked out from what it reports; 2D profiles are flat faces combined in 3D; offset has no "simple" mode. Its own
  `OcctKernel` wrapper leaks on booleans, so the backend drives the raw kernel.

### Speed

Building each part (the modelling steps, median of 3; a run's first part also pays for warming up, so the filleted
box reads high on every kernel — the paired runs in [Making WASMLib faster](#making-wasmlib-faster-november-2026) are
warm):

| Part | OCCT 7 | OCCT 8 | WASMLib | smlibwasm |
|---|---:|---:|---:|---:|
| Box, every edge filleted (8 three-way corners) | **68 ms** | 93 ms | 80 ms | 142 ms |
| L-bracket: join, 3 holes, r6 corner, then every edge r1 | 165 ms | **127 ms** | 134 ms | 404 ms |
| Plate with 48 holes (one hole step) | 149 ms | **123 ms** | 177 ms | 659 ms |
| Box with boss, shelled 2 mm | 157 ms | 200 ms | **134 ms** | 344 ms |
| M8 bolt, real thread | 115 ms | **75 ms** | 489 ms | 4 374 ms |
| M8 nut, tapped hole | 1 991 ms | 1 522 ms | **166 ms** | 9 837 ms |
| Knurled knob (3 026 faces) | 1 965 ms | 1 598 ms | **1 223 ms** | 8 123 ms |
| Engraved text (796 faces) | 699 ms | 1 014 ms | **622 ms** | 2 039 ms |
| Helical gear, 30 teeth | 944 ms | 1 812 ms | **730 ms** | 2 763 ms |
| Coincident-face joins and a flush cut | 35 ms | 66 ms | **8 ms** | 13 ms |
| 12 pins patterned and joined | 29 ms | **25 ms** | 36 ms | 93 ms |
| Draft, four walls 3° | **11 ms** | 22 ms | **11 ms** | 17 ms |

Meshing the result for STL (fine):

| Part | OCCT 7 | OCCT 8 | WASMLib | smlibwasm |
|---|---:|---:|---:|---:|
| Box, every edge filleted | **25 ms** | 28 ms | 28 ms | 46 ms |
| L-bracket | 75 ms | **70 ms** | 82 ms | 156 ms |
| Plate with 48 holes | 222 ms | 219 ms | **189 ms** | 359 ms |
| M8 bolt | 7 367 ms | 13 974 ms | **910 ms** | 2 096 ms |
| M8 nut | 1 366 ms | 1 373 ms | **233 ms** | 612 ms |
| Knurled knob | 321 ms | 328 ms | **243 ms** | 375 ms |
| Engraved text | 131 ms | 131 ms | **115 ms** | 192 ms |
| Helical gear | 202 ms | 260 ms | **192 ms** | 559 ms |
| 12 pins | 33 ms | **32 ms** | 55 ms | 93 ms |

Single operations through the interface:

| Operation | OCCT 7 | OCCT 8 | WASMLib | smlibwasm |
|---|---:|---:|---:|---:|
| Fillet 12 box edges, then the volume | 38 ms | 52 ms | **33 ms** | 111 ms |
| 48 holes, one boolean | **92 ms** | 339 ms | 251 ms | 616 ms |
| 48 holes, one at a time | 991 ms | 1 206 ms | **383 ms** | 726 ms |
| Twisted extrusion (thread section, 20 turns), then its volume | **30 ms** | 1 748 ms | 540 ms | 17 072 ms |
| Shell a filleted box | 58 ms | **55 ms** | 183 ms | 576 ms |
| STEP export | 97 ms | 85 ms | **61 ms** | 141 ms |
| Fine mesh of a filleted box | 73 ms | 72 ms | **70 ms** | 210 ms |

| | OCCT 7 | OCCT 8 | WASMLib | smlibwasm |
|---|---:|---:|---:|---:|
| WebAssembly | 23 MB (5.7 MB brotli) | 21.3 MB (5.3 MB brotli) | **7.0 MB (2.0 MB brotli)** | 9.4 MB (2.6 MB brotli) |
| Load in Node | 360 ms | 344 ms | **123 ms** | 216 ms |
| Licence | LGPL-2.1 (+ exception) | LGPL-2.1 (wrapper MIT/Apache) | **Apache-2.0** | Apache-2.0 (wrapper MIT) |

### Reading it

1. **WASMLib is SMLib done properly.** Same kernel as smlibwasm, but faster on all 12 parts (up to 59× on the
   tapped nut), on every mesh, and 32× on the twist; smaller and quicker to load. Upstream's own SM_API test suite
   passes 127/127 in it, with its speed changes as without. Much of smlibwasm's slowness was its wrapper, not SMLib.
2. **Against OpenCascade 7, SMLib is now ahead on most parts.** WASMLib wins the knurled knob (1.6× quicker), the
   tapped nut (12×), engraved text, the helical gear (1.3×), the shelled box with a boss, coincident-face booleans,
   one-at-a-time holes (2.6×), STEP export and nearly every mesh — thread meshes 6–8× faster, so a printable bolt
   (build + STL) takes 1.4 s against OpenCascade's 7.5 s. Fillets, the bracket and the draft are level. Still slower:
   shelling curved faces (3.2×), one boolean with many tools (2.7×), a bolt's build (2–4×; OpenCascade's own bolt
   time moved 209 → 115 ms between runs) and the plate of holes (1.2×). It is a third the size, loads 2–3× faster, and
   is Apache-licensed.
3. **OpenCascade 8 through occt-wasm is a wash.** Faster than OpenCascade 7 on threads, knurls and the bracket,
   slower on gears, text, fillets and one-step booleans; its volume calculation is slow on threads (most of the
   twisted-extrusion time) and its thread meshes are slower still. Same licence, a facade that lacks a few calls DadCAD
   relies on (one test fails, continuity is approximated), and only a little smaller.

### Recommendation (November 2026, before v0.16.0)

At the time of these runs the recommendation was to stay on OpenCascade 7 for completeness (STEP import, mesh import's
reconstruction) while WASMLib matched or beat it on most parts. Adam's call was to switch: see
[WASMLib as the kernel](#wasmlib-as-the-kernel-v0160) for what that took. OpenCascade 8 through occt-wasm stays a
benchmark candidate only (revisit if opencascade.js stops being updated or occt-wasm's facade fills its gaps;
`DADCAD_KERNEL=occtwasm`).

## Closing WASMLib's gaps (November 2026)

The comparison above left WASMLib two gaps to close before it could stand in for OpenCascade: no twisted extrusion
(threads and helical gears were lofts, 15× slower than OpenCascade on a bolt), and many-tool booleans run one tool at a
time. Both were worked on in WASMLib itself (`bind/build.cpp`) and in the backend, behind switches, with this
benchmark as the gate. WASMLib before → after, same machine, same day (median of 3):

| | Before | After |
|---|---:|---:|
| M8 bolt, real thread — build | 1 858 ms | **461 ms** (4.0×) |
| M8 nut, tapped hole — build | 2 625 ms | **150 ms** (17×) |
| Helical gear, 30 teeth — build | 2 622 ms | **1 166 ms** (2.2×) |
| Twisted extrusion (thread section, 20 turns), then its volume | 1 810 ms | **590 ms** (3.1×) |
| M8 bolt — STL mesh | 1 228 ms | 925 ms |
| 48 holes, one boolean (median of 9 back-to-back runs, twice) | 320–372 ms | 315–348 ms |
| Every other part and operation | | level (within the run-to-run spread) |
| WebAssembly | 6.92 MB | 6.96 MB (brotli 2.0 MB both) |

Every part still builds valid and closed with the same volume as before; the engine tests on WASMLib are unchanged
(all pass but mesh import's OpenCascade-built reconstruction).

### Screw sweep — on (`DADCAD_WASMLIB_SCREW=0` goes back to the loft)

WASMLib's `screwSweep` moves a closed profile along an axis while turning it about the axis. Each profile curve sweeps
one B-spline face: every control point of the curve follows its own helix, fitted by a cubic B-spline through points a
few degrees apart with the ends' directions exact, so any section of the face is the profile itself, turned, to within
2e-4 mm (the step is worked out from that: a cubic through points *h* radians apart on a circle of radius *r* strays
5/384·*r*·*h*⁴). The profile and its turned copy close the ends, and the faces are glued along the edges known to meet
— SMLib's general stitch searches and measures every pair, which was most of the time on a long thread. Its volume
comes back exactly (the profile's area × the distance along the axis), so it's never integrated.

The nut gains the most, and not only from the sweep (568 → 198 ms for the thread solid). The tapped hole's thread is
built once and moved into place, and moving a body used to drop the volume it knew, so SMLib integrated the thread's
volume from scratch: 2.1 s for the loft, 10.7 s for the swept face (SMLib integrates it ~5× slower, for reasons not
pinned down — not its fitting tolerance, nor which way its parameters run). The backend now carries a known volume
through any move (scaled by the move's determinant), and its area through rigid ones. With the sweep on and the volume
carried, the nut is 12× quicker than on OpenCascade.

### Many-tool booleans — measured, and off (`DADCAD_WASMLIB_MANY=1` turns it on)

SM_API's list union drops pieces of tools that don't touch, which is why the backend cut tools one at a time. WASMLib's
`mergeDisjoint` copies Breps side by side into one without intersecting anything, and the backend can now put several
tools into one boolean: tools whose boxes overlap are joined first, the groups (which can't touch) merged, and one cut
or join does the lot. It works — same volumes, valid — but it isn't faster, so by the gate it stays off:

- 48 holes cut from a plate in one boolean: 220–290 ms, against 161–170 ms one at a time (the cut alone, in
  WebAssembly). Batches of 2, 4, 8 or 16 tools: no better. Natively (g++ -O2) the two ways are level, 210–250 ms each
  with the cylinders built.
- Why, from a callgrind profile of the native build: ~60% of a hole cut is imprinting each circle into the plate
  (`SmBrep::MakeEdgeInFace`) and dropping it onto the cylinder (`SmSurface::DropCurve`) — work done per intersection,
  whichever way the tools come. SMLib's one-at-a-time cut is already cheap (349 ms here, against OpenCascade's
  830 ms); it's OpenCascade whose cost is per boolean.
- Also tried and dropped: building a cylinder by gluing its three faces directly instead of SMLib's stitch — 25%
  quicker natively, level in WebAssembly (48 cylinders: 90 against 92 ms).

**The lead for next time:** in every profile with cylinders in it — hole cuts, building cylinders, their volumes —
30–45% of the time is `SmCone::Evaluate`, because SMLib evaluates a cylinder's or cone's derivatives through its NURBS
form (`N_SrfDerivs`) and only its points from the circle. (`N_SrfDerivs` itself is now 2.6× quicker — see below —
which took most of the sting out of this.)

### Bounding boxes

SMLib's quick box goes by control nets, which bulge up to two fifths of a radius outside round faces turned off the
axes, and its tight box is slow (70 ms on the 48-hole plate). Ø6 pins copied round an axis came back with boxes up to
1.2 mm too big — boxes the view and the bed checks use (`tests/fastbool.test.ts` failed on WASMLib). WASMLib's
`brepBox` takes the quick box of every face and tightens only the round faces that reach outside the rest — a flat face from its outer loop's edges, a cylinder or cone
from its edges (a ruled face never reaches past them), only the edges that stick out: exact on both, 0.09 ms on the
plate (the quick box: 0.06 ms).

## Making WASMLib faster (November 2026)

After the screw sweep, WASMLib was still 1.3–4.7× slower than OpenCascade on fillets, shells, engraved text and
knurls. Replaying the real calls from these benchmark parts natively (g++ -O2) under callgrind showed it wasn't
WebAssembly — native SMLib was as slow — but SMLib doing far more work than the answer needs:

- **Curved work** (fillets, shells, volumes, hole cuts): 33–58% of the time in `N_SrfDerivs`, NLib's NURBS surface
  derivatives, which took the rational derivatives of every basis function before summing them — and cylinders and
  cones are evaluated through it too.
- **Booleans between many faces** (the knurl, text): every face of one body intersected with every face of the other —
  435 456 pairs to join a knurl's ring to its knob — and, for faces lying in one plane, every edge of both classified
  against both: a 126-sided knob end against each of 126 coplanar facets.
- **Text**: classifying a point on the plate's top face marched round every letter-shaped hole already cut in it.
- **Volume**, which the engine asks for after nearly every fillet, shell and boolean as a check: SMLib integrated all
  26 mass properties (moments, products of inertia) at every step to return one number.

Five changes to SMLib in WASMLib (first as patch files, now commits in its copy of SMLib, `smlib/`, each listed in
`smlib/README.md`) fix those without changing what's built: a face pair or edge or loop is only skipped where its
answer is known in advance, and the derivative rewrite is the same maths done the textbook way (The NURBS Book, A4.4).
Volumes move within the accuracy asked for (a filleted box's error went from 1.7e-6 to 1.1e-6, a cylinder's from 3e-7
to 1.3e-5). Upstream's SM_API suite still passes 127/127 — quicker, 78 → 57 s in WebAssembly — every part in this
benchmark is valid with the same volume, and the engine tests on WASMLib are unchanged. And in the backend, a flat
face's normal now comes from its plane instead of a call into the kernel: deciding which edges to draw asked 36 000
times on the knurl.

Before → after on WASMLib, the two builds alternated on the same machine, median of 5 warm runs each, two rounds
(OpenCascade 7 alongside, from the two four-way runs):

| | Before | After | OpenCascade 7 |
|---|---:|---:|---:|
| Engraved text | 1 350–1 500 ms | **670–710 ms** (2.1×) | 695–809 ms |
| Knurled knob | 4 740–4 890 ms | **2 530–2 900 ms** (1.7–1.9×) | 1 907–2 184 ms |
| Plate with 48 holes | 308–345 ms | **196–202 ms** (1.6×) | 136–156 ms |
| Box, every edge filleted | 59–84 ms | **44–53 ms** (1.3–1.5×) | 65–71 ms |
| L-bracket | 136–231 ms | **108–128 ms** (1.3×) | 129–154 ms |
| Fillet 12 box edges, then the volume | 46–69 ms | **34 ms** (1.4×) | 33–34 ms |
| Shell a filleted box | 234–245 ms | **186–195 ms** (1.3×) | 54–65 ms |
| 48 holes, one at a time | 388–520 ms | **308–320 ms** (1.3×) | 830–887 ms |
| Box with boss, shelled | 117–204 ms | 100–144 ms (noisy) | 112–144 ms |

Natively, per call (instructions where this machine's timing was too noisy to tell): a fillet 22% fewer
instructions, a shell 26% fewer, a volume 16.5 → 6.4 ms, the knurl's join 3.7 → 1.4 s, the 11th letter's cut
295 → 75 ms.

**Does Manifold make up for it?** No — it covers a different moment. Manifold (`src/kernel/fastbool.ts`) only stands
in while a size is being dragged, and only for steps that add, cut or intersect (booleans, patterns, Combine, text):
it cuts the meshes already drawn so the view keeps up, then the exact kernel rebuilds when the finger lifts. Fillets,
shells, threads and knurls are never previewed that way, and every rebuild after an edit, every export and every
measurement runs on the exact kernel. Manifold is kernel-agnostic, so it would do the same over WASMLib; it hides
boolean latency mid-drag, not kernel speed.

**What was left after this round** (shells, knurls) is taken up in the next section.

## Knurls and shells, second round (November 2026)

WASMLib now carries SMLib's source itself (`smlib/` in WASMLib) rather than patching a submodule at build time: the
first round's five changes and everything since are ordinary commits there, each marked `WASMLib:` in the code and
listed with its measurement in `smlib/README.md`; `git diff ae7cce2 -- smlib/` shows them all.

Replaying the knurled knob's 3 400-facet join natively under callgrind (5.45 billion instructions) showed the time
going to SMLib's bookkeeping, not its geometry:

- **Deleting what the boolean throws away** (37%): each face or wire edge deleted asked whether the shell still hung
  together by walking the whole 3 400-face shell from one vertex. A search out from all the vertices in question at
  once, a vertex each in turn, stops as soon as they meet — almost always after a step or two — or when the smallest
  piece runs out, and when the shell does split only that piece is walked. 2.16 billion → 83 million.
- **Building the result face by face** (23% after that): each new face asked whether it closed off a region by
  walking out from it until the walk came round to its other side — most of the open shell, each time. Searching from
  both sides at once shows nearly every face doesn't; the full walk still decides the few that may. 772 → 172 million.
- **Classifying intersection lines on many-edged faces**: every edge's box rebuilt from the classification line's end
  points, every vertex dropped onto the line, every loop gathered with a search for repeats (the square of a 126-edge
  loop). The box test now runs before the call with the line's box worked out once, vertices nowhere near the line
  are skipped, and loops are gathered in one pass: 1.46 → 0.86 billion for the classification as a whole.

All of these skip only work whose answer is known in advance: every replayed call of the benchmark parts gives the
same faces, edges, vertices, shells and volume (to 1e-7) as before.

Shells were different: their time is spread across SMLib's offset algorithm, which works on general NURBS — tracing
each edge onto its face to get its 2D trim curve (36%, a quarter of those traces repeated after the surfaces are
trimmed), merging the offset pieces with a boolean (30%), removing knots from the fitted curves (10%), evaluating
curves and surfaces. The surface evaluation underneath it all now runs as code written for degrees 1 to 3 — the same
steps in the same order, so the same values to the last bit — which takes a shell 10% fewer instructions and a fillet
8% fewer; the rest is the algorithm itself.

Before → after on WASMLib, from the two four-way runs (median of 3; OpenCascade 7 alongside, this run — its own
numbers moved by up to 10% between the runs, so smaller changes are noise):

| | Before | After | OpenCascade 7 |
|---|---:|---:|---:|
| Knurled knob | 2 606 ms | **1 223 ms** (2.1×) | 1 965 ms |
| Engraved text | 721 ms | **622 ms** (1.16×) | 699 ms |
| Helical gear | 883 ms | **730 ms** (1.2×) | 944 ms |
| Box with boss, shelled | 153 ms | **134 ms** (1.14×) | 157 ms |
| Shell a filleted box | 229 ms | 183 ms (1.25×) | **58 ms** |
| Fine mesh of a filleted box | 141 ms | **70 ms** (2.0×) | 73 ms |
| M8 nut, meshed | 350 ms | **233 ms** (1.5×) | 1 366 ms |
| M8 bolt, meshed | 1 060 ms | **910 ms** (1.16×) | 7 367 ms |

Per call, the old and new WASMLib alternated in one process (median of 4–6): the knurl's join 1 391 → 384 ms (3.6×),
cutting the 11th letter 100 → 76 ms, shelling the filleted box 320 → 269 ms. Every part is valid with the same
volume on all four kernels; the engine tests on WASMLib are unchanged (437 checks; mesh import's reconstruction still
needs OpenCascade); upstream's SM_API suite passes 127/127 natively and in WebAssembly.

**What's left, if WASMLib is to match OpenCascade everywhere:**

- **Shells (3.2×).** SMLib's offset algorithm, as above. Each part is its own piece of work: analytic trim
  curves where an offset edge lies on a plane, cylinder or sphere instead of tracing it, analytic line/quadric
  intersections in the merge, and knot removal that doesn't search for each basis function's maximum numerically.
- **One boolean with many tools (2.6×)**, partly making each cylinder: SMLib finds a new solid's outside by
  ray-casting (`FindInfiniteRegion`, 7 M instructions for a three-face cylinder). Real hole steps make one and copy it.
- **Knurls are done**: WASMLib is now the quickest of the four on the knurled knob. Its ring is still made as 3 400
  faces and stitched; gluing them pair by pair was tried and is slower.
- **A bolt's build (2.2×)**, now the screw sweep's own fitting and gluing.

## WASMLib as the kernel (v0.16.0)

From v0.16.0 the app's worker models on WASMLib. Making it the default meant closing what OpenCascade did that the
engine tests didn't cover, and keeping OpenCascade for what SMLib can't read:

- **STEP import, read by DadCAD** (`src/kernel/geom/wasmlib/step.ts`): a small ISO 10303-21 parser and a reader for the
  B-rep entities CAD programs write — planes, cylinders, cones, spheres, tori, surfaces of revolution and linear
  extrusion, B-spline surfaces and curves (rational or not; OpenCascade's periodic ones made clamped by knot insertion),
  lines, circles, ellipses, seams, poles, length units, and solids with voids (each hollow made a solid and taken away).
  Each face becomes NURBS data; WASMLib's `brepFromFaces` makes the faces and stitches them; planes, cylinders, cones,
  spheres and tori are found again (`withAnalytics`). An OpenCascade-written plate with a hole, a box with every edge
  rounded, a ball, an ellipsoid, a turned part, a twisted bar and a box with a hollow all come in with the same faces
  and volume (`tests/step.test.ts`). A file it refuses (an assembly placed by transforms, an unknown surface, faces that
  don't close) is read by OpenCascade instead and brought across as STEP; if neither can read its solids whole, the
  import says so, naming what wasn't understood.
- **OpenCascade only on demand**: the worker loads it (23 MB) the first time an import needs it — such a STEP file, mesh
  import (its own worker, as before), or a BRep body saved by an older version. Its shapes come across as STEP and are
  checked by surface area (not volume: SMLib's stitch turns every face outward, so a face OpenCascade held inside out
  — mesh import's rebuilt solids now and then have one — comes across right).
- **WASMLib's STEP writer** wrote a hole's wall as a solid of its own (it grouped faces by SMLib's upward faceuse,
  which on a hole's wall is on the material side), so a plate with a hole went out as a box plus a tube. Faces now go
  with the shell on their material side, and a hollow is written as a solid with voids; OpenCascade reads both back as
  one solid of the same volume.
- **Smooth chains rounded whole**: OpenCascade's fillet and chamfer take every edge running on smoothly from a picked
  one (the top edge of a block with rounded corners goes all the way round); SMLib's take just the edge. The backend
  now follows the chain (within ~0.5°) before calling SMLib: the block's volume 35 632 → 35 516 mm³, OpenCascade's.
- **Sweeps along paths of several edges** were refused (SMLib's curve sweep takes one curve), and even along one edge
  the profile was moved: SMLib's sweep puts the profile's first point on the path. WASMLib's `sweepPath` keeps the
  profile where it was drawn — a prism along a line, a revolve round an arc, along anything else SMLib's own sweep
  surface with nothing moved first (v0.16.1: the path's start put at the origin heading along x, the profile moved
  with it, then everything moved back; v0.16.0 refused a profile off the path there) — carries it on across smooth
  joins and mitres corners as OpenCascade's "right corner" pipe (each straight pipe cut back to the plane halfway
  between the directions, and run on to it outside the corner). Volumes and bounding boxes match OpenCascade on
  straight, bent, cornered, closed and spline paths, with round or lopsided profiles on the path or off it
  (`tests/sweep.test.ts`, both kernels).
- **Two-distance chamfers** (v0.16.1): SMLib has none, and v0.16.0 only cut a wedge off a straight edge between flat
  faces — wrongly, in an inside corner, where it cut into the part. Now each edge's chamfer is a solid: its
  cross-section at the edge's start (the edge, the two points the distances away on the faces — on a round face, that
  far in a straight line, as OpenCascade measures — and two corners a little past the faces) carried along the edge by
  `sweepPath` when it's the same cross-section all along (checked at eight points: straight edges, round edges between
  faces turned about the same axis, flat curves such as an extruded spline's outline), or lofted through sections every
  few degrees when the faces meet at a changing angle (a slanted cut through a cylinder, two pipes' junction). It's cut
  off an outside edge and added in an inside corner. One picked edge carries on along a smooth chain. Fourteen cases
  match OpenCascade's volume to within 0.01 mm³ at tight integration (`tests/chamfer.test.ts`); round an extruded
  spline OpenCascade's own chamfer is 3.5% short of Pappus, and WASMLib's matches Pappus. SMLib's booleans can come
  back empty where lofted pieces close a ring face to face (two pipes' junction, in one order of its three pieces):
  the pieces are applied on copies, and a failure starts again with the failed piece first.

The tests run on WASMLib by default now: 537 checks pass on it at v0.16.1 (21 of them mesh import's, its reconstruction on
OpenCascade and its results built on SMLib), and the same suite passes with `DADCAD_KERNEL=occt`. The benchmark after
these changes (OpenCascade 7 and WASMLib, one run): every part valid and closed, volumes as in the four-way run (the
shelled box with a boss −0.52%, as noted above), times within the run-to-run spread of the tables above.

What OpenCascade still does, and what SMLib still refuses, is listed under ROADMAP's
[Kernel improvements](../ROADMAP.md#kernel-improvements).

## OpenCascade gone, and the three slow spots (v0.17.0)

v0.17.0 takes OpenCascade out of the app and works on the three places WASMLib was furthest behind it (ROADMAP's
*Faster* list).

### What OpenCascade still did, now on WASMLib

- **Mesh import's rebuilt solids** (`src/mesh2solid/brep.ts`). Each face is given as NURBS data (`geom/nurbs.ts`): the
  fitted plane, cylinder, cone, ball or torus as its surface, with its seam (where a closed surface meets itself) put
  where the face doesn't reach; its edges as lines, arcs or curves through the mesh's edge points, the same curve for
  both faces that share it; a free-form region as a bicubic patch fitted to its points and held hard to its edges
  (in place of OpenCascade's `BRepOffsetAPI_MakeFilling`), and a face that goes all the way round as a band between its
  rims. WASMLib's `brepFromFaces` makes and stitches them (`facesToBody` in the backend) and returns the areas asked
  for, so each analytic face is still checked against the mesh's area. Three things SMLib needed that OpenCascade's
  sewing hid: a sliver region thinner than the tolerance (a fine mesh leaves them at a cone's tip) stops SMLib's
  stitch closing anything, so slivers are handed to the neighbour they run along first; a face whose edges
  stray off its fitted surface is made from trim curves worked out on the surface (`uv_trim` in WASMLib); and WASMLib's
  STEP writer, which asked SMLib for a point inside each face, takes the middle of a sliver's corners when SMLib finds
  none (a facet a tenth of a millimetre long at an egg's tip failed the whole export).
- **Working out the steps that made a part** (`rebuild.ts`) goes through `K`. A cross-section is the solid cut by a
  half-space box (its faces lying on the cutting plane); two sections are the same region when they have the same area
  and the same boundary curves (no 2D booleans); the holes in a section are its faces' inner boundaries, less any
  face standing inside them. On the way, the backend's `solids()` was fixed for a boolean that leaves one solid's skin
  in two shells meeting only at their corners (a rib cut off a plate came back as two zero-volume pieces).
- **Old projects' rebuilt bodies** (`src/io/brep.ts`): OpenCascade's binary BRep (BinTools, V1–V4) read in
  TypeScript — locations, curves, surfaces, the topology — and written out as STEP, which the project keeps from then
  on. Five bodies saved by v0.16 (`tests/fixtures/legacy`): four come back with OpenCascade's volume and area; v0.16.4
  itself opened one of them, because full round faces came across as slivers when their seam wasn't at the surface's
  own start (fixed in the STEP reader: the NURBS surface's seam now goes where the face has its seam edge, or in the
  widest gap). The fifth, an organic mesh's smooth patches sewn to facets with OpenCascade edges up to 0.12 mm apart,
  doesn't close on SMLib at any tolerance (v0.16.4 couldn't open it either): it says so.
- **STEP files the reader didn't know**: assemblies are followed (mapped items, and relationships with a
  transformation, told apart by which representation holds each placement, as OpenCascade does), so a part used twice
  comes in twice; offset surfaces are read (planes, cylinders, cones, balls and tori moved exactly; a free-form
  surface fitted and checked to a micron); and a solid that doesn't close is stitched again with looser tolerances (up
  to 0.01 mm), then small flat holes where a face is missing are filled.

### Faster

The three items on ROADMAP's *Faster* list, each found by replaying the real call natively under callgrind
(`tools/native` in WASMLib) and fixed in WASMLib (commit `ce9c35e`) or the backend:

- **A bolt's thread** (WASMLib's screw sweep): once its faces were glued, SMLib looked for the solid's outside by
  firing a ray at the whole long thread face and sorting the faces round every edge. Which side is out is known from
  the way the profile moves, so the edges are glued without region tracking and the inside made a region from the
  start face's inner side (the general way runs if that doesn't give a closed solid). Natively 350 → 15 ms.
- **One boolean with many tools**: each cylinder of a size is now made once and copied into place (an SMLib cylinder
  costs a ray-cast to find its outside: 48 made 65 ms natively, 48 copies 1.6 ms).
- **Shells**: SMLib traces every edge onto each face it bounds to get its trim curve. On a cylinder, cone or ball the
  parameters of a point are known in closed form, so `wl_DropOnRevolution` (`SmSurfaceDropLib.cpp`) works the trim
  curve out directly — a straight line in the parameters first, else a cubic through more points until it's within
  the tolerance asked for — and SMLib's trace only runs when that fails. Natively a shell of a filleted box
  1 049 → 1 003 million instructions, a box's 12 fillets 182 → 145 million, 48 cylinders 523 → 458 million and their
  cuts 904 → 837 million; the same faces, edges and shells, volumes the same to the 7th figure. The rest of a shell is
  the merge of the offset pieces (~30%) and evaluating the fillets' B-spline surfaces (~28%): still on the ROADMAP.

Before → after on WASMLib (`node bench/run.mjs --kernels wasmlib --runs 3`, v0.16.4 and v0.17.0 each run alone on the
same machine, median of 3; OpenCascade 7 from a paired run the same day). Every part valid and closed, with the same
faces and volumes as before (to the third decimal):

| | v0.16.4 | v0.17.0 | OpenCascade 7 |
|---|---:|---:|---:|
| M8 bolt, real thread (build) | 561 ms | **34 ms** | 108 ms |
| Twisted extrusion (thread section, 20 turns) | 378 ms | **27 ms** | 81 ms |
| M8 nut, tapped hole | 152 ms | **93 ms** | 2 540 ms |
| 48 holes, one boolean | 217 ms | 149 ms | **86 ms** |
| 48 holes, one at a time | 270 ms | **184 ms** | 1 038 ms |
| Shell a filleted box | 220 ms | 183 ms | **53 ms** |
| Box with boss, shelled 2 mm | 135 ms | **88 ms** | 152 ms |
| Fillet 12 box edges, then the volume | 30 ms | **24 ms** | 37 ms |
| Helical gear | 661 ms | **546 ms** | 851 ms |
| Knurled knob, engraved text, bracket, plate of holes | level | level | |

Upstream's SM_API suite passes 127/127 with the changes, in WebAssembly (43 s) and natively (48 s).

### The bundle

The app's offline cache (what the service worker keeps) goes from 71 files and 34.4 MB to 67 files and 11.3 MB:
OpenCascade's WebAssembly (23 MB, 7.3 MB gzipped) and its loader are gone, and mesh import's worker loads WASMLib
(the same 7.1 MB file the modeller uses, cached once). `replicad`, `replicad-opencascadejs`, `occt-wasm` and
`@classcad/smlibwasm` are devDependencies, for the comparison backends in the tests and the benchmark;
`tests/kernel.test.ts` fails if anything the app runs imports them.

## Threads drawn smoothly again (v0.17.1)

From v0.16.0 every thread drew with dark stripes running along it and a line down its crest. OpenCascade's backend
had sampled big spline faces on a grid for the view (`geom/occt/display.ts`); on WASMLib the view used SMLib's general
tessellator, which works in the parameter plane. A thread's flank is one B-spline face, a twisted extrusion of the
thread's cross-section: one parameter goes round the cross-section, the other along the turns, so both run round the
axis, 2° apart in space. Triangles laid out in that plane fold in space: 35% of an M20 thread's at the view's
tolerance, 9% at export quality, still 1.3% at 750 000 triangles (2.6 s). No setting of the tessellator fixed it
(angle, aspect ratio, edge length, chord height). The flank itself is smooth: sampled 1 600 times along, neighbouring
normals turn at most 1.8°.

WASMLib's `displayMesh` (`bind/objects.cpp`) samples such faces on a grid instead: a B-spline face with 3 000+ control
points, or whose parameter lines meet at under 15°, that is all of a rectangle of its parameters (SMLib's
`FindIfRectangularTrim`, or a loop whose edges lie on the box's sides to within the tolerance: a thread cut to a nut's
height, trimmed by its top and bottom). The steps each way come from the surface's curvature along a few lines (what
an adaptive split would take, up to double where it's uneven, at least one per knot span), normals from its
derivatives, each cell split along its shorter diagonal; the other faces are copied out and tessellated without it.
The grid keeps to the tolerance an unthreaded body gets (a threaded body's coarser one is for the tessellator).
The view's edges now say which are seams (SMLib lists a seam's face once), so the line down the flank is gone.

View mesh, WASMLib before → after (OpenCascade 7's grid alongside); "folded": sampled flank triangles facing into the
part:

| | Before | After | OpenCascade 7 |
|---|---:|---:|---:|
| M8 × 30 thread | 700 ms, 30 k triangles, 25% folded | **31 ms**, 169 k, 0.8%* | 131 ms, 108 k |
| M20 × 20 thread | 267 ms, 16 k, 35% folded | **15 ms**, 87 k, 0 | 44–81 ms, 35 k |
| M8 nut (tapped) | 241 ms, 9 k, 21% folded | **52 ms**, 56 k, 0 | |
| Helical gear (723 small faces) | 170–180 ms | 177–185 ms (none gridded) | |

\* slivers in a sheared grid whose facet tips past the surface's normal; every triangle is wound the way the normals
drawn at its corners face (OpenCascade's grid, normals from neighbouring samples, isn't: a third of an M20's). Within
0.02–0.05 mm of the surface. Exports still use the tessellator (the grid doesn't share points with the faces beside it):
its folds there are small (0.03 mm at export quality) but are on the roadmap. `tests/threadview.test.ts` checks the
three threads; WASMLib's own tests check a thread-like screw sweep.

## Held to plain geometry (v0.28.0)

Until v0.28 DadCAD's kernel was judged by OpenCascade's: where the two agreed on faces and volume, a part was taken to be
right. On random parts each of them is wrong about as often as the other, so neither can be the judge. For v0.28 the answers
come from outside any kernel:

| Check | What it makes | What it's held to |
|---|---|---|
| `bench/csgfuzz.ts` | boxes, rods, cones, balls and rings joined, cut and overlapped, eight operations a part; `HAIR=1` puts them a few thousandths of a millimetre out of line | the exact length of material along squared lines through the part, worked out from the solids' own equations (`bench/csg.ts`); the volume from its triangles |
| `bench/cubes.ts` | boxes on a whole-number grid | the cubes counted: volume, and how many pieces |
| `bench/sketches.ts` | closed outlines of lines, arcs and splines, pushed, turned, swept and lofted | the outline's own area and middle (Green's theorem, by hand), and Pappus |
| `bench/shapes.ts` | lines, circles, arcs, rectangles and splines dropped on a sheet | the sheet filled in from the outside: which shapes there are |
| `bench/stepround.ts` | round parts written as STEP, seams taken out as most CAD programs write them, and read back | what they were |
| `bench/stepfuzz.ts` | whole everyday parts, every tool taking its turn | OpenCascade, each difference looked at by hand (it was wrong about as often) |
| `bench/sameness.ts` | the same kind of parts, built as drawn and then turned, a tenth as big and eight times as big | themselves: the same volume and the same faces |
| `bench/copies.ts` | a part joined to, cut by and crossed with a copy of itself a hair away | points on both of them |
| `bench/corners.ts`, `bench/lugs.ts` | rods, blocks and lugs on and beside plates with square, rounded and bevelled edges, every corner rounded and bevelled | the exact amount where it can be worked out, OpenCascade elsewhere |

| | v0.27 | v0.28 |
|---|---:|---:|
| Random cuts, joins and overlaps not right | 97 of 2 936 | 2 of 2 913 (refused; none wrong) |
| …with a hair between the parts | 35 of 1 808 (19 without a word) | 0 of 1 809 |
| Counted cubes: wrong volume / wrong number of pieces / good parts called invalid | 37 / 552 / 1 845 of 20 532 | 0 / 0 / 0 of 41 316 |
| Outlines made into solids: refused / wrong by over 0.5% | 248 / 44 of 1 024 | 0 / 0 of 2 016 (within 6e-9) |
| Sketches with a shape missing or there twice | 7 of 1 500 | 9 of 11 500 (all with splines or arcs that nearly touch themselves or one another) |
| Round STEP files without seams read wrong | 28 of 29 | 0 of 29, and 0 of 60 domes written by hand |

### What was wrong, and where it's fixed

- **SMLib's own bugs** are fixed in its source, each with what went wrong and what was measured in
  [WASMLib's `smlib/README.md`](https://github.com/au12/WASMLib/blob/main/smlib/README.md#bugs-fixed): crossings lost by a
  search that can be solved (line against cylinder, cone, ball and ring), crossings that stopped half way, which side of a
  skin is solid, two arcs of one circle taken for two curves, triangles inside out.
- **What it can't do, asked another way.** A boolean is looked at before it's believed (`boolean` in
  `geom/wasmlib/index.ts`): no open edge, no wall left inside, something where something must be; and where the two bodies are
  a hair out of line (`hairApart`), points on both of them must have become what they should (`booleanWitness`). If not, it's
  asked again at another size (`resized`: SMLib tells what meets from what doesn't by fixed distances, so what it loses its way on it mostly does
  sixteen times as big, or a sixteenth; by a power of two, so not a digit is lost), with the tool or the part in halves, or the tool lined up by up to
  0.00005 mm, or it's refused. Of 900 parts joined to near copies of themselves, 127 were refused before that way was added and 43 are now; none is wrong. A fillet is held
  to each edge's own depth, to every face it doesn't come near being where it was, and to leaving no step (`blend.ts`); a shell to its wall's
  thickness all over, along its edges too, and to having no crack (`hollow.ts`, `verify.ts`). What isn't right is made in groups, by cutting the corner
  off as a solid of its own, or slab by slab.
- **What a file leaves out.** SolidWorks, Onshape, NX and Creo write a rod's side as two circles with nothing between; SMLib
  trims a face in its surface's parameters and needs the seam. `geom/seams.ts` works out where one goes.

### Crashes

A call that reads freed memory usually gets away with it in WebAssembly, where address 0 can be read too: what comes of it shows
somewhere else, as "null function or function signature mismatch", or not at all. So the calls are written down
(`bench/record.ts`) and made again natively, kernel and bindings built with AddressSanitizer (WASMLib's
`tools/native/player.cpp`): 4.8 million calls from the tests and from bringing in the corpus's mesh files. Some thirty faults came
of it, nearly all in SMLib's fillets and in how it glues what two bodies share; several of them had stopped imports now and then. A further
hundred thousand random rounds and bevels (`tools/native/filfuzz.cpp`) ran until the last forty thousand went by without one.

When the kernel does stop, nothing in its memory can be trusted (a trap skips every destructor), so every later call is
refused, whatever it's inside of (`KernelFell`), and the worker starts a fresh one, builds the part again and leaves out the
step that did it. `tests/kernelfell.test.ts`.

### Volumes

SMLib summed volume, area and moments with a Runge-Kutta solver along each face's outline and another across the face at every
step. At the setting DadCAD used (1e-3) that was 0.6% out on a D-shaped slab, 1.4% on a part from a STEP file, 0.3% on an M8
thread. Gauss's rule from corner to corner gives eight figures in a third of the time (0.6 ms for 2.6 on the benchmark's
plate; 52 for 147 on a 228-face import; 160 for 206 on the thread). `weigh` in `verify.ts` still holds the number to
the drawn mesh's own volume.

### Memory

The browser's garbage collector sees a shape as a few bytes of JavaScript, whatever it holds in the kernel, and came to it late
or never. The worker now says after each request what's still wanted and frees the rest (`tidy`), and keeps no more than 20,000
faces of earlier results for undo. A knurled knob resized sixty times: 1,002 MB and growing → 241 MB, flat. A plate with twelve
holes rebuilt 400 times: 241 MB and growing → 67 MB, flat.

### Speed

Our kernel now and in v0.27, on the same machine a few minutes apart (`node bench/run.mjs --kernels wasmlib --runs 7`, twice each,
the middle of the two; ms). Every result is looked at now, which is what the small parts pay for:

| | v0.27 | v0.28 | | v0.27 | v0.28 |
|---|---:|---:|---|---:|---:|
| Box, all edges rounded | 22 | 51 | Engraved text | 420 | 453 |
| Bracket | 68 | 123 | Helical gear | 400 | 395 |
| Plate with a grid of holes | 133 | 105 | Flush booleans | 6 | 6 |
| Shelled box with a boss | 76 | 42 | Holes in a ring | 22 | 23 |
| M8 bolt | 28 | 45 | Draft | 7 | 33 |
| M8 nut | 75 | 68 | 48 holes in one boolean | 130 | 93 |
| Knurled knob | 1 010 | 1 090 | Shelling a rounded box | 129 | 133 |

In the four-kernel run the same day the rounded box took 126 ms, the knob 1 068 and the bracket 115, against OpenCascade 7's 188, 1 382
and 327; OpenCascade is still quicker at the plate with a grid of holes (86 against 119) and at shelling a rounded box (52 against 146).
