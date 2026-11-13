// Mesh import, v0.22 — reading the intent: holes named for what they are and matched to the Hole tool's presets (an M3
// clearance hole, a heat-set insert, a counterbore for an M4 cap screw, a hex pocket as a nut trap, a magnet pocket, a
// bearing seat, a pilot for a screw into plastic), and Stand it square for a part saved tilted.
import { build, box, check, near, withWasmlib } from "./lib";
import { toSTL } from "../src/io/export";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";
import { holeIntent } from "../src/mesh2solid/intent";

const meshToSolid = (...a: Parameters<typeof convert>) => withWasmlib(() => convert(...a));

// ---- the presets, from measurements
{
  const it = (h: any) => holeIntent({ through: true, flat: false, depth: 10, kind: "simple", ...h });
  const a = it({ diameter: 3.4 });
  check("intent: a Ø3.4 hole right through is an M3 clearance hole, drawn Ø3 with a sliding fit", a?.one === "M3 clearance hole" && a.diameter === 3 && a.fit === "sliding", JSON.stringify(a));
  const b = it({ diameter: 3.52 });
  check("intent: …Ø3.52 is still M3 clearance, kept at its size (no fit gives it)", b?.one === "M3 clearance hole" && b.diameter === 3.52 && b.fit === "exact", JSON.stringify(b));
  check("intent: a Ø3.9 hole through clears no screw: just a hole", it({ diameter: 3.9 }) === null);
  const ins = it({ diameter: 4.0, through: false, flat: true, depth: 6.7 });
  check("intent: a flat Ø4 hole 6.7 deep is a heat-set insert M3", ins?.kind === "insert" && ins.insertSize === "M3" && ins.depth === 6.7, JSON.stringify(ins));
  check("intent: …5 deep it's a short one, still an insert", it({ diameter: 4.0, through: false, flat: true, depth: 5 })?.kind === "insert");
  check("intent: …but 2 mm deep it's too shallow for one", it({ diameter: 4.0, through: false, flat: true, depth: 2 })?.kind !== "insert");
  const mag = it({ diameter: 6.1, through: false, flat: true, depth: 3.1 });
  check("intent: a flat Ø6.1 pocket 3.1 deep is a 6 × 3 magnet's, a press fit", mag?.kind === "magnet" && mag.magnetSize === "6 × 3" && mag.fit === "press" && mag.diameter === 6, JSON.stringify(mag));
  const cb = it({ kind: "counterbore", diameter: 4.5, cbDiameter: 8, cbDepth: 4.4 });
  check("intent: Ø4.5 under an Ø8 counterbore 4.4 deep is for an M4 cap screw", cb?.one === "Counterbore for M4 cap screw" && cb.kind === "counterbore", JSON.stringify(cb));
  const brg = it({ kind: "counterbore", diameter: 15, cbDiameter: 22.1, cbDepth: 7 });
  check("intent: an Ø22.1 seat 7 deep over a Ø15 hole is a 608 bearing's", brg?.kind === "bearing" && brg.bearingSize === "608" && brg.cbDiameter === 22.1, JSON.stringify(brg));
  const nut = it({ kind: "nutTrap", diameter: 3.6, nutAF: 5.7, nutDepth: 2.6 });
  check("intent: a hex pocket 5.7 across over a Ø3.6 hole is an M3 nut trap, a snug fit", nut?.kind === "nutTrap" && nut.nutSize === "M3" && nut.fit === "snug" && nut.nutAF === 5.5 && nut.diameter === 3.4, JSON.stringify(nut));
  const pilot = it({ diameter: 2.4, through: false, depth: 10 });
  check("intent: a blind Ø2.4 hole 10 deep is a pilot for an M3 screw", pilot?.kind === "selfTap" && pilot.screwSize === "M3", JSON.stringify(pilot));
  check("intent: a tapped hole is named by its thread, not read again", it({ diameter: 3.4, tapped: true }) === null);
}

// ---- a plate drilled with the Hole tool's presets, as a mesh: every hole comes back as what it was
const T = { standard: "ISO", label: "M6x1", major: "6", pitch: "1", clearance: "0.15", leftHand: false };
const hole = (id: string, pts: [string, string][], extra: any) => ({ id, name: id, type: "hole", plane: { origin: [-60, -30, 12], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: pts, kind: "simple", fit: "exact", diameter: "3", depth: "10", through: true, flat: false, cbDiameter: "8", cbDepth: "4", csDiameter: "8", csAngle: "90", tapped: false, thread: T, targets: ["b"], ...extra });
const part = await build([box("b", 120, 60, 12),
  hole("ins", [["10", "15"], ["10", "45"]], { kind: "insert", insertSize: "M3", diameter: "4", depth: "6.7", through: false }),
  hole("clr", [["30", "15"], ["30", "45"]], { diameter: "3", fit: "sliding" }),
  hole("cb", [["50", "15"]], { kind: "counterbore", diameter: "4.5", cbDiameter: "8", cbDepth: "4.4" }),
  hole("nut", [["50", "45"]], { kind: "nutTrap", nutSize: "M3", diameter: "3.4", nutAF: "5.5", nutDepth: "2.6", fit: "snug" }),
  hole("mag", [["70", "15"]], { kind: "magnet", magnetSize: "6 × 3", diameter: "6", depth: "3.1", through: false, flat: true, fit: "press" }),
  hole("brg", [["100", "30"]], { kind: "bearing", bearingSize: "608", diameter: "15", cbDiameter: "22.1", cbDepth: "7" }),
  hole("cs", [["70", "45"]], { kind: "countersink", diameter: "3.4", csDiameter: "6.5", csAngle: "90" }),
  hole("tap", [["85", "12"]], { kind: "selfTap", screwSize: "M3", diameter: "2.4", depth: "10", through: false }),
]);
check("drilled plate builds", !part.problems.length, part.problems.join("; "));
const tris = part.eng.exportMesh(["b"], "fine");
const stl = new Uint8Array(toSTL(tris));
const names = (r: any) => (r.steps ?? []).filter((s: any) => s.type === "hole").map((s: any) => s.name).sort();
const want = ["Bearing seat 608", "Counterbore for M4 cap screw", "Countersunk hole M3", "Heat-set inserts M3 ×2", "M3 clearance holes ×2", "Magnet pocket 6 × 3", "Nut trap M3", "Pilot hole M3"];
{
  const r: any = await meshToSolid(stl, "plate.stl", { units: "mm" });
  check("plate: every hole named for what it is", JSON.stringify(names(r)) === JSON.stringify(want), JSON.stringify(names(r)));
  const by = (n: string) => r.steps.find((s: any) => s.name === n);
  check("plate: the inserts are Hole steps of the insert kind, M3", by("Heat-set inserts M3 ×2")?.kind === "insert" && by("Heat-set inserts M3 ×2")?.insertSize === "M3");
  check("plate: the nut trap is one Hole step (pocket and bolt hole), M3 nut, snug", by("Nut trap M3")?.kind === "nutTrap" && by("Nut trap M3")?.nutSize === "M3" && by("Nut trap M3")?.fit === "snug" && by("Nut trap M3")?.nutAF === "5.5");
  check("plate: the clearance holes drawn Ø3, sliding fit", by("M3 clearance holes ×2")?.diameter === "3" && by("M3 clearance holes ×2")?.fit === "sliding");
  check("plate: the bearing seat keeps its press fit (Ø22.1, not rounded to 22)", by("Bearing seat 608")?.cbDiameter === "22.1" && by("Bearing seat 608")?.bearingSize === "608");
  check("plate: …and what's left is one sketch pushed up (no hex pocket left in it)", r.report.tree?.kind === "extrude" && r.report.tree.sketches === 1 && !r.report.tree.cuts, JSON.stringify(r.report.tree));
  check("plate: square already — nothing to stand square", !r.report.square);
}

// ---- stand it square: the same plate saved tilted (30° about x, 10° about z)
{
  const ax = (30 * Math.PI) / 180, az = (10 * Math.PI) / 180;
  const Rx = [1, 0, 0, 0, Math.cos(ax), -Math.sin(ax), 0, Math.sin(ax), Math.cos(ax)];
  const Rz = [Math.cos(az), -Math.sin(az), 0, Math.sin(az), Math.cos(az), 0, 0, 0, 1];
  const mul = (A: number[], B: number[]) => [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => A[3 * r] * B[c] + A[3 * r + 1] * B[3 + c] + A[3 * r + 2] * B[6 + c]));
  const R = mul(Rz, Rx);
  const turned = tris.map((m) => ({ ...m, vertices: Float32Array.from(m.vertices) }));
  const P = turned[0].vertices;
  for (let i = 0; i < P.length; i += 3) { const [x, y, z] = [P[i], P[i + 1], P[i + 2]]; P[i] = R[0] * x + R[1] * y + R[2] * z; P[i + 1] = R[3] * x + R[4] * y + R[5] * z; P[i + 2] = R[6] * x + R[7] * y + R[8] * z; }
  const tilted = new Uint8Array(toSTL(turned as typeof tris));
  const r: any = await meshToSolid(tilted, "tilted.stl", { units: "mm" });
  const sq = r.report.square;
  check("tilted: the review offers to stand it square, turning it about 31°", !!sq && near(sq.degrees, 31.4, 0.05), JSON.stringify(sq?.degrees));
  const r2: any = await meshToSolid(tilted, "tilted.stl", { units: "mm", square: sq.R });
  check("tilted: stood square, it comes back like the plate saved square — a sketch pushed up and every hole", r2.report.tree?.kind === "extrude" && JSON.stringify(names(r2)) === JSON.stringify(want), JSON.stringify([r2.report.tree, names(r2)]));
  check("tilted: …with nothing left to square", !r2.report.square);
}
