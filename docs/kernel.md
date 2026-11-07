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
candidate). Median of 3 cold builds per part, kernels alternated, full detail (real threads and knurls), on an
otherwise idle 2-core machine. Raw numbers: `bench/results.json`.

### Does it work?

| | OCCT 7 | OCCT 8 | WASMLib | smlibwasm |
|---|---:|---:|---:|---:|
| Engine tests outside mesh import (220) | 220 | 219 | **220** | 220 |
| Kernel contract checks (12) | 12 | 12 | 12 | 12 |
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
  join for 2D offsets (mitred, tips cut), no twisted extrusion (lofted through sections 24° apart: a thread's volume
  within ~6e-5), no STEP writer (WASMLib has its own), no STEP import, no mesh → B-rep conversion (one face per
  triangle, sewn: fine for a few thousand). It also works round four SM_API quirks found on the way: a list union
  (`SmApiMergeBreps`) drops pieces of disjoint tools, so many-tool booleans run one tool at a time; `SmApiCut` leaves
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
| Box, every edge filleted (8 three-way corners) | 44 ms | 67 ms | 100 ms | 92 ms |
| L-bracket: join, 3 holes, r6 corner, then every edge r1 | 148 ms | 92 ms | **122 ms** | 325 ms |
| Plate with 48 holes (one hole step) | 125 ms | 116 ms | 191 ms | 447 ms |
| Box with boss, shelled 2 mm | 108 ms | 115 ms | 134 ms | 248 ms |
| M8 bolt, real thread | 90 ms | 52 ms | 1 356 ms | 2 925 ms |
| M8 nut, tapped hole | 1 388 ms | 1 116 ms | 2 009 ms | 6 851 ms |
| Knurled knob (3 026 faces) | 1 396 ms | 1 014 ms | 3 406 ms | 6 854 ms |
| Engraved text (796 faces) | 532 ms | 714 ms | 953 ms | 1 445 ms |
| Helical gear, 30 teeth | 594 ms | 1 252 ms | 1 885 ms | 1 746 ms |
| Coincident-face joins and a flush cut | 26 ms | 34 ms | **6 ms** | 9 ms |
| 12 pins patterned and joined | 20 ms | 16 ms | 31 ms | 63 ms |
| Draft, four walls 3° | 7 ms | 13 ms | 7 ms | 9 ms |

Meshing the result for STL (fine):

| Part | OCCT 7 | OCCT 8 | WASMLib | smlibwasm |
|---|---:|---:|---:|---:|
| Box, every edge filleted | 11 ms | 20 ms | 34 ms | 34 ms |
| L-bracket | 68 ms | 53 ms | 80 ms | 117 ms |
| Plate with 48 holes | 166 ms | 188 ms | **155 ms** | 285 ms |
| M8 bolt | 4 792 ms | 9 877 ms | **727 ms** | 1 483 ms |
| M8 nut | 936 ms | 883 ms | **205 ms** | 459 ms |
| Knurled knob | 235 ms | 184 ms | **171 ms** | 378 ms |
| Engraved text | 104 ms | 77 ms | **65 ms** | 136 ms |
| Helical gear | 157 ms | 136 ms | 141 ms | 297 ms |
| 12 pins | 23 ms | 24 ms | 38 ms | 59 ms |

Single operations through the interface:

| Operation | OCCT 7 | OCCT 8 | WASMLib | smlibwasm |
|---|---:|---:|---:|---:|
| Fillet 12 box edges | 23 ms | 32 ms | 35 ms | 66 ms |
| 48 holes, one boolean | 61 ms | 310 ms | 215 ms | 391 ms |
| 48 holes, one at a time | 696 ms | 736 ms | **348 ms** | 523 ms |
| Twisted extrusion (thread section, 20 turns), then its volume | 23 ms | 1 158 ms | 1 480 ms | 11 930 ms |
| Shell a filleted box | 49 ms | 50 ms | 199 ms | 404 ms |
| STEP export | 51 ms | 54 ms | **40 ms** | 105 ms |
| Fine mesh of a filleted box | 57 ms | 47 ms | 55 ms | 128 ms |

| | OCCT 7 | OCCT 8 | WASMLib | smlibwasm |
|---|---:|---:|---:|---:|
| WebAssembly | 23 MB (5.7 MB brotli) | 21.3 MB (5.3 MB brotli) | **6.9 MB (2.0 MB brotli)** | 9.4 MB (2.6 MB brotli) |
| Load in Node | 290 ms | 168 ms | **84 ms** | 130 ms |
| Licence | LGPL-2.1 (+ exception) | LGPL-2.1 (wrapper MIT/Apache) | **Apache-2.0** | Apache-2.0 (wrapper MIT) |

### Reading it

1. **WASMLib is SMLib done properly.** Same kernel as smlibwasm, but faster on 10 of 12 parts (1.3–3.4×; the
   filleted box and the gear are level), on 11 of 12 meshes, and 8× on the twist; smaller and quicker to load. Its build
   is faithful: upstream's own SM_API test suite passes 127/127 in it, within ~7% of a native build's time. Much of
   smlibwasm's slowness was its wrapper, not SMLib.
2. **Against OpenCascade 7, SMLib is now competitive but not ahead.** WASMLib wins the bracket, coincident-face
   booleans, one-at-a-time holes, STEP export and nearly all meshing — threads mesh 4–7× faster, so a printable
   bolt (build + STL) takes 2.1 s against OpenCascade's 4.9 s. But everyday fillets, shells, text and gears are
   1.2–4× slower, the one-step hole grid 1.5×, and a thread *build* is 15× slower: SMLib has no screw sweep, so a
   twist is a loft. It is a third the size, loads 3× faster, and is Apache-licensed.
3. **OpenCascade 8 through occt-wasm is a wash.** Faster than OpenCascade 7 on threads, knurls and the bracket,
   slower on gears, text, fillets and one-step booleans; its volume calculation is slow on threads (most of the
   twisted-extrusion time) and its thread meshes are slower still. Same licence, a facade that lacks a few calls DadCAD
   relies on (one test fails, continuity is approximated), and only a little smaller.

### Recommendation

1. **Stay on OpenCascade 7 (opencascade.js).** It is the fastest on the steps people do most (fillets, shells, text,
   gears), close on threads, and has no gaps. Neither challenger beats it overall.
2. **Make WASMLib the SMLib backend and keep it tested; drop smlibwasm.** WASMLib supersedes it on every count, runs
   every engine test, and is the switch to make if the licence ever matters (closed-source or app-store builds) — it
   would cost speed on fillets, shells and threads, and STEP import. Re-run `node bench/run.mjs` when that question
   comes up; the slow spots to attack first are SMLib's twist (a native screw sweep) and its volume integration.
3. **Don't move to occt-wasm yet.** Revisit if opencascade.js stops being updated or occt-wasm's facade fills its
   gaps; the backend is ready (`DADCAD_KERNEL=occtwasm`).
