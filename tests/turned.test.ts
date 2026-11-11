// Turned parts (v0.19): a revolved shaft's faces are cylinders and cones to every tool (SMLib calls them all "surfaces
// of revolution"), so a thread goes on a revolved shaft; a thread cut with print clearance on the shaft sized for it
// doesn't warn; and mesh import rebuilds a turned part — a flared neck, a thread — as one profile sketch (lines, arcs,
// a spline where it curves any other way) spun round its axis, with the thread as a step.
import { build, check, near, withWasmlib, K } from "./lib";
import { STD_PLANES } from "../src/core/types";
import { toSTL } from "../src/io/export";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";

const meshToSolid = (...a: Parameters<typeof convert>) => withWasmlib(() => convert(...a));
const wasmlib = K.name === "wasmlib";

// a turned part on the XY plane round X: a flange, a neck flaring into it (a spline), and a shaft
const P = (id: string, x: number, y: number) => ({ id, x, y });
const pts = [P("a", 0, 0), P("b", 0, 12), P("c", 3, 12), P("d", 3, 9), P("n1", 5, 7.6), P("n2", 9, 6.4), P("e", 14, 6), P("f", 30, 6), P("g", 30, 0)];
const ents = [
  { id: "l1", kind: "line", p1: "a", p2: "b" }, { id: "l2", kind: "line", p1: "b", p2: "c" }, { id: "l3", kind: "line", p1: "c", p2: "d" },
  { id: "s1", kind: "spline", pts: ["d", "n1", "n2", "e"] },
  { id: "l4", kind: "line", p1: "e", p2: "f" }, { id: "l5", kind: "line", p1: "f", p2: "g" }, { id: "l6", kind: "line", p1: "g", p2: "a" },
];
const sk = { id: "s", name: "s", type: "sketch", plane: STD_PLANES.XY, points: pts, entities: ents, constraints: [] };
const rev = { id: "r", name: "r", type: "revolve", profile: { sketch: "s", seeds: [[2, 3]] }, axis: "X", angle: "360", op: "new", targets: [] };
const thread = { id: "th", name: "th", type: "thread", face: { body: "r", p: [24, 6, 0] }, spec: { standard: "ISO", label: "M12x1.75", major: "12", pitch: "1.75", clearance: "0.15", leftHand: false }, full: false, length: "12", offset: "0", chamfer: false };

const plain = await build([sk, rev]);
check("revolve: builds", !plain.problems.length, plain.problems.join("; "));
if (wasmlib) {
  const types = (plain.shape("r") as any).faces.map((f: any) => f.geomType);
  check("revolve: a straight face swept round the axis is a cylinder (and a slanted one a cone), not a 'surface of revolution'", types.includes("CYLINDRE"), types.join(","));
}
const t = await build([sk, rev, thread]);
check("revolve: a thread goes on the revolved shaft", !t.problems.length, t.problems.join("; "));
// (M12 with 0.15 clearance per side: the shaft is turned to Ø11.7 for it)
const pts2 = pts.map((p) => (p.y === 6 ? { ...p, y: 5.85 } : p));
const t2 = await build([{ ...sk, points: pts2 }, rev, { ...thread, face: { body: "r", p: [24, 5.85, 0] } }]);
check("thread: on a shaft made smaller by its clearance, no 'Face is Ø… but … expects' warning", !t2.problems.length, t2.problems.join("; "));

// …and back from its mesh: one profile sketch with a spline, a revolve, the thread as a step
const stl = new Uint8Array(toSTL(t.eng.exportMesh(["r"], "fine")));
const t0 = Date.now();
const r = await meshToSolid(stl, "turned.stl", { units: "mm" });
const secs = (Date.now() - t0) / 1000;
const tree = r.kind === "solid" ? (r.tree ?? []) : [];
const sketch: any = tree.find((f: any) => f.type === "sketch");
check("mesh import: a turned part comes back as a profile sketch spun round its axis", r.kind === "solid" && tree.some((f: any) => f.type === "revolve") && !!sketch, `${r.kind} ${tree.map((f: any) => f.type).join(",")}`);
check("mesh import: …the flared neck a spline in the sketch", !!sketch && sketch.entities.some((e: any) => e.kind === "spline"), sketch ? sketch.entities.map((e: any) => e.kind).join(",") : "no sketch");
const th: any = r.kind === "solid" ? r.steps.find((s: any) => s.type === "thread") : null;
check("mesh import: …and its thread a thread step, M12", !!th && /M12/.test(th.spec.label), JSON.stringify(th?.spec ?? r.kind));
check("mesh import: …in a few seconds", secs < 15, `${secs} s`);
