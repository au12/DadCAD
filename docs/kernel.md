# The geometry kernel

DadCAD's modelling engine (`src/kernel/engine.ts` and its helpers) builds every part through one interface,
`src/kernel/geom/api.ts`. A **backend** implements it on a real B-rep kernel. Swapping kernels means writing a backend,
not touching the engine.

| Backend | Where | Kernel | Status |
|---|---|---|---|
| `occt` | `src/kernel/geom/occt/` | OpenCascade 7 via replicad + opencascade.js (WASM) | **In use** (the app's worker, all tests) |
| `occtwasm` | `src/kernel/geom/occtwasm/` | OpenCascade 8 via [occt-wasm](https://github.com/andymai/occt-wasm) (WASM) | Candidate: tests and benchmarks only |
| `wasmlib` | `src/kernel/geom/wasmlib/` | NVIDIA's SMLib built from source as [WASMLib](https://github.com/au12/WASMLib) (WASM) | Candidate: tests and benchmarks only |
| `smlib` | `src/kernel/geom/smlib/` | NVIDIA's SMLib via [smlibwasm](https://www.npmjs.com/package/@classcad/smlibwasm) (WASM) | Reference: tests and benchmarks only |

The three candidates are dev dependencies: nothing of theirs is bundled into the app.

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
- **The boundary is enforced**: `tests/kernel.test.ts` fails if anything outside a backend imports replicad.

One deliberate exception: mesh import's B-rep **reconstruction** (`src/mesh2solid/brep.ts`, `rebuild.ts`) still builds
OpenCascade shapes directly from fitted surfaces. It meets the engine through the interface; porting it is the
remaining work for a full switch.

### Picking a backend

The worker calls `useKernel(occtKernel(oc))` once at start-up. Tests and benchmarks load others by name
(`tests/kernels.ts`):

```bash
npm test                                   # OpenCascade 7 (the app's)
DADCAD_KERNEL=wasmlib npm test             # the same engine tests on WASMLib (or occtwasm, smlib)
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
| Mesh import (21; its reconstruction is OpenCascade-built) | 21 | 17 | — | — |
| STEP export / import | ✓ / ✓ | ✓ / ✓ | ✓ (WASMLib's own writer) / ✗ | ✓ / ✓ |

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

Building each part (the modelling steps, median of 3):

| Part | OCCT 7 | OCCT 8 | WASMLib | smlibwasm |
|---|---:|---:|---:|---:|
| Box, every edge filleted (8 three-way corners) | 65 ms | 97 ms | 130 ms | 130 ms |
| L-bracket: join, 3 holes, r6 corner, then every edge r1 | 154 ms | 119 ms | 137 ms | 400 ms |
| Plate with 48 holes (one hole step) | 136 ms | 169 ms | 298 ms | 621 ms |
| Box with boss, shelled 2 mm | 112 ms | 157 ms | 141 ms | 291 ms |
| M8 bolt, real thread | 109 ms | 87 ms | 461 ms | 3 904 ms |
| M8 nut, tapped hole | 1 817 ms | 1 446 ms | **150 ms** | 9 112 ms |
| Knurled knob (3 026 faces) | 1 907 ms | 1 424 ms | 4 394 ms | 7 521 ms |
| Engraved text (796 faces) | 695 ms | 807 ms | 1 619 ms | 2 125 ms |
| Helical gear, 30 teeth | 1 002 ms | 1 860 ms | 1 166 ms | 2 386 ms |
| Coincident-face joins and a flush cut | 32 ms | 60 ms | **7 ms** | 12 ms |
| 12 pins patterned and joined | 27 ms | 22 ms | 43 ms | 82 ms |
| Draft, four walls 3° | 10 ms | 17 ms | 11 ms | 13 ms |

Meshing the result for STL (fine):

| Part | OCCT 7 | OCCT 8 | WASMLib | smlibwasm |
|---|---:|---:|---:|---:|
| Box, every edge filleted | 13 ms | 26 ms | 24 ms | 45 ms |
| L-bracket | 76 ms | 66 ms | 102 ms | 158 ms |
| Plate with 48 holes | 199 ms | 187 ms | 191 ms | 364 ms |
| M8 bolt | 6 375 ms | 13 008 ms | **925 ms** | 2 022 ms |
| M8 nut | 1 297 ms | 1 177 ms | **225 ms** | 645 ms |
| Knurled knob | 268 ms | 332 ms | **226 ms** | 353 ms |
| Engraved text | 108 ms | 103 ms | **80 ms** | 181 ms |
| Helical gear | 226 ms | 189 ms | **165 ms** | 380 ms |
| 12 pins | 28 ms | 31 ms | 53 ms | 79 ms |

Single operations through the interface:

| Operation | OCCT 7 | OCCT 8 | WASMLib | smlibwasm |
|---|---:|---:|---:|---:|
| Fillet 12 box edges | 34 ms | 50 ms | 46 ms | 94 ms |
| 48 holes, one boolean | 98 ms | 271 ms | 427 ms¹ | 650 ms |
| 48 holes, one at a time | 830 ms | 891 ms | **349 ms** | 642 ms |
| Twisted extrusion (thread section, 20 turns), then its volume | 28 ms | 1 476 ms | 590 ms | 15 754 ms |
| Shell a filleted box | 54 ms | 61 ms | 252 ms | 593 ms |
| STEP export | 86 ms | 90 ms | **54 ms** | 148 ms |
| Fine mesh of a filleted box | 60 ms | 75 ms | 94 ms | 160 ms |

¹ A noisy run: nine back-to-back runs of the same operation gave 315–348 ms (median), on this build and on the one
before it alike. WASMLib still cuts the tools one at a time here; see below.

| | OCCT 7 | OCCT 8 | WASMLib | smlibwasm |
|---|---:|---:|---:|---:|
| WebAssembly | 23 MB (5.7 MB brotli) | 21.3 MB (5.3 MB brotli) | **7.0 MB (2.0 MB brotli)** | 9.4 MB (2.6 MB brotli) |
| Load in Node | 295 ms | 219 ms | **148 ms** | 157 ms |
| Licence | LGPL-2.1 (+ exception) | LGPL-2.1 (wrapper MIT/Apache) | **Apache-2.0** | Apache-2.0 (wrapper MIT) |

### Reading it

1. **WASMLib is SMLib done properly.** Same kernel as smlibwasm, but faster on 10 of 12 parts (up to 60× on the
   tapped nut; the filleted box and the draft are level), on every mesh, and 27× on the twist; smaller and quicker to
   load. Its build is faithful: upstream's own SM_API test suite passes 127/127 in it, within ~7% of a native build's
   time. Much of smlibwasm's slowness was its wrapper, not SMLib.
2. **Against OpenCascade 7, SMLib is now competitive on threads and still behind on everyday features.** WASMLib wins
   the tapped nut (12× quicker), coincident-face booleans, one-at-a-time holes, STEP export and nearly all meshing —
   threads mesh 6–7× faster, so a printable bolt (build + STL) takes 1.4 s against OpenCascade's 6.5 s. Its own screw
   sweep brought a bolt's *build* from 15× slower to about 4× (0.46 s against 0.11 s) and the helical gear level. But
   fillets, shells, text, knurls and the one-step hole grid are 1.3–4.7× slower. It is a third the size, loads 2×
   faster, and is Apache-licensed.
3. **OpenCascade 8 through occt-wasm is a wash.** Faster than OpenCascade 7 on threads, knurls and the bracket,
   slower on gears, text, fillets and one-step booleans; its volume calculation is slow on threads (most of the
   twisted-extrusion time) and its thread meshes are slower still. Same licence, a facade that lacks a few calls DadCAD
   relies on (one test fails, continuity is approximated), and only a little smaller.

### Recommendation

1. **Stay on OpenCascade 7 (opencascade.js).** It is the fastest on the steps people do most (fillets, shells, text,
   gears), close on threads, and has no gaps. Neither challenger beats it overall.
2. **Make WASMLib the SMLib backend and keep it tested; drop smlibwasm.** WASMLib supersedes it on every count, runs
   every engine test, and is the switch to make if the licence ever matters (closed-source or app-store builds) — it
   would cost speed on fillets, shells and text, and STEP import. Re-run `node bench/run.mjs` when that question
   comes up; the slow spots to attack next are how SMLib evaluates cylinders and cones (below) and its volume
   integration.
3. **Don't move to occt-wasm yet.** Revisit if opencascade.js stops being updated or occt-wasm's facade fills its
   gaps; the backend is ready (`DADCAD_KERNEL=occtwasm`).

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
form (`N_SrfDerivs`) and only its points from the circle. Working the derivatives out from the circle would speed up
every hole, but it is a change inside SMLib, which WASMLib so far builds unmodified from upstream.

### Bounding boxes

SMLib's quick box goes by control nets, which bulge up to two fifths of a radius outside round faces turned off the
axes, and its tight box is slow (70 ms on the 48-hole plate). Ø6 pins copied round an axis came back with boxes up to
1.2 mm too big — boxes the view and the bed checks use (`tests/fastbool.test.ts` failed on WASMLib). WASMLib's `brepBox` takes the quick box of every face and
tightens only the round faces that reach outside the rest — a flat face from its outer loop's edges, a cylinder or cone
from its edges (a ruled face never reaches past them), only the edges that stick out: exact on both, 0.09 ms on the
plate (the quick box: 0.06 ms).
