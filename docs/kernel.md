# The geometry kernel

DadCAD's modelling engine (`src/kernel/engine.ts` and its helpers) builds every part through one interface,
`src/kernel/geom/api.ts`. A **backend** implements it on a real B-rep kernel. Swapping kernels means writing a backend,
not touching the engine.

| Backend | Where | Kernel | Status |
|---|---|---|---|
| `occt` | `src/kernel/geom/occt/` | OpenCascade 7.x via replicad + opencascade.js (WASM) | **In use** (the app's worker, all tests) |
| `smlib` | `src/kernel/geom/smlib/` | NVIDIA's SMLib via [smlibwasm](https://www.npmjs.com/package/@classcad/smlibwasm) (WASM) | Candidate: tests and benchmarks only |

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
remaining work for a full switch (it needs a "build a face on this analytic surface, trimmed by these curves" API that
only makes sense to design against a second real backend).

### Picking a backend

The worker calls `useKernel(occtKernel(oc))` once at start-up. Tests use OpenCascade unless told otherwise:

```bash
npm test                          # OpenCascade
DADCAD_KERNEL=smlib npm test      # the same engine tests on SMLib
node bench/run.mjs --runs 3       # OpenCascade vs SMLib on DadCAD parts → bench/results.json
```

## OpenCascade vs SMLib — results (November 2026)

Both kernels compiled to WebAssembly, in the same Node 22 process DadCAD's tests use, building the same documents
through the same engine. Median of 3 cold builds; full detail (real threads and knurls). Raw numbers:
`bench/results.json`.

### Does it work?

**Yes — remarkably well.** On SMLib, every engine test outside mesh import passes: **220 of 220** (sketch → extrude,
fillets beside fillets, variable fillets, two-distance chamfers, shell, threads, knurls, text, gears, OpenSCAD import,
split-to-fit-bed with connectors, print checks, snapping, paint), plus the 25 interface checks. Mesh import wasn't
counted: its reconstruction is OpenCascade-built (see above).

Every benchmark part builds as a closed, valid solid on both, and the volumes agree:

| Part | OCCT build | SMLib build | OCCT mesh | SMLib mesh | Volume Δ | Notes |
|---|---:|---:|---:|---:|---:|---|
| Box, every edge filleted (8 three-way corners) | 54 ms | 137 ms | 14 ms | 44 ms | 0.000% | |
| L-bracket: join, 3 holes, r6 corner, then every edge r1 | 129 ms | 414 ms | 74 ms | 152 ms | 0.000% | |
| Plate with 48 holes (one hole step) | 167 ms | 614 ms | 221 ms | 382 ms | 0.000% | |
| Box with boss, shelled 2 mm | 140 ms | 289 ms | 2 ms | 7 ms | −0.52% | SMLib rounds the inner concave corners (25 faces vs 22) — arguably better for printing |
| M8 bolt, real thread | 131 ms | 4 121 ms | 7 012 ms | 1 911 ms | −0.17% | thread surface approximated differently |
| M8 nut, tapped hole | 1 835 ms | 9 130 ms | 1 268 ms | 575 ms | +0.05% | |
| Knurled knob (3 026 faces) | 1 802 ms | 7 494 ms | 283 ms | 378 ms | 0.000% | |
| Engraved text (796 faces) | 656 ms | 1 911 ms | 118 ms | 192 ms | 0.000% | |
| Helical gear, 30 teeth | 823 ms | 2 482 ms | 202 ms | 452 ms | 0.000% | |
| Coincident-face joins and a flush cut | 32 ms | 12 ms | 2 ms | 2 ms | 0.000% | |
| 12 pins patterned and joined | 27 ms | 86 ms | 31 ms | 86 ms | 0.000% | |
| Draft, four walls 3° | 9 ms | 14 ms | 0.7 ms | 0.6 ms | 0.000% | |

Single operations through the interface:

| Operation | OCCT | SMLib |
|---|---:|---:|
| Fillet 12 box edges | 31 ms | 85 ms |
| 48 holes, one boolean | 83 ms | 546 ms |
| 48 holes, one at a time | 881 ms | 673 ms |
| Twisted extrusion (thread section, 20 turns) | 29 ms | 15 985 ms |
| Shell a filleted box | 54 ms | 531 ms |
| STEP export | 50 ms | 117 ms |
| Fine mesh of a filleted box | 57 ms | 170 ms |

| | OCCT | SMLib |
|---|---:|---:|
| WebAssembly | 23 MB (7.3 MB gzip) | 9.4 MB (2.2 MB brotli) |
| Load in Node | 259 ms | 171 ms |
| Licence | LGPL-2.1 (+ exception) | Apache-2.0 (smlibwasm: MIT) |

### Reading it

1. **SMLib is correct enough to run DadCAD today.** Nothing in the suite or the benchmark failed on it; volumes match
   to the last digit except where the kernels legitimately differ (inner shell corners, a thread surface's
   approximation). On fillets — the reason to look at it — it built everything OpenCascade built, including the
   three-way corners and the fillet-beside-a-fillet case, but this sample didn't contain a fillet OpenCascade
   *fails* on, so it doesn't show SMLib being better there.
2. **It's 2–5× slower on everyday steps** (fillet, holes, shell, text, gear), and **much slower on threads**: the
   engine builds a thread as a twisted extrusion, which SMLib can only do as a twisted sweep (16 s for 20 turns vs
   29 ms). SMLib's own way — the tooth swept along a helix, then fused — brings an M8×25 bolt to ~1.7 s, still
   ~10× OpenCascade. It *meshes* threads 2–4× faster.
3. **Some of the gap is the wrapper, not the kernel.** smlibwasm checks results as it goes (volume changes,
   validity, a guard worker for fillets on imported parts) and its multi-tool boolean runs the tools one by one. A
   leaner build straight on SMLib's `SM_API` would close part of the gap; how much is unknown.
4. **Smaller and faster to load** (9.4 MB vs 23 MB of WASM), and **Apache-licensed**, which matters for native app
   stores and closed-source selling.

### Recommendation

1. **Stay on OpenCascade for now.** DadCAD's feel depends on rebuilds landing in tens of milliseconds; SMLib through
   smlibwasm would make every step 2–5× slower and threads unusable as built today.
2. **Keep the SMLib backend alive** — it costs nothing in the app (it's a dev dependency, never bundled) and
   `DADCAD_KERNEL=smlib npm test` keeps it honest. Re-run the benchmark when: smlibwasm or solidcore (the Rust port)
   gets faster, DadCAD goes native (benchmark native SMLib vs native OpenCascade there — the WASM gap may not carry
   over), or the LGPL becomes a real obstacle to selling.
3. **If it ever becomes the default**, build threads as helical sweeps on SMLib (behind the same `threadedSolid`
   call), and port mesh import's reconstruction.
