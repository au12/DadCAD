// Automatically Adjust Tolerances for My Printer: threads get more clearance in an adjusted export
import { build, check, cylinder } from "./lib";
import { adjustThreads } from "../src/kernel/engine";
import { newDoc } from "../src/core/types";

const M10 = { standard: "ISO", label: "M10x1.5", major: "10", pitch: "1.5", clearance: "0.15", leftHand: false };
const rod = cylinder("b", 10, 20);
const thread = { id: "t", name: "Thread", type: "thread", face: { body: "b", p: [5, 0, 10] }, spec: M10, full: false, length: "12", offset: "0", chamfer: false };
const tapped = { id: "h", name: "Hole", type: "hole", plane: null, points: [], kind: "simple", fit: "exact", diameter: "5", depth: "10", through: true, cbDiameter: "9", cbDepth: "3", csDiameter: "10", csAngle: "90", tapped: true, thread: { ...M10, clearance: "0.1" }, targets: [] };
{
  const doc = newDoc("t"); doc.features.push(rod as any, thread as any, tapped as any, { ...thread, id: "t2", suppressed: true } as any);
  const a = adjustThreads(doc, 0.1);
  const t = a.doc.features.find((f) => f.id === "t") as any, h = a.doc.features.find((f) => f.id === "h") as any, s = a.doc.features.find((f) => f.id === "t2") as any;
  check("adjusted export: every built thread gets the extra clearance", a.count === 2 && t.spec.clearance === "(0.15) + 0.1" && h.thread.clearance === "(0.1) + 0.1" && s.spec.clearance === "0.15" && (doc.features[1] as any).spec.clearance === "0.15");
}
{
  const plain = await build([rod, thread]);
  const loose = await build([rod, { ...thread, spec: { ...M10, clearance: "(0.15) + 0.1" } }]);
  check("a thread with more clearance is slimmer", !plain.problems.length && !loose.problems.length && loose.volume("b") < plain.volume("b") - 1, `${plain.volume("b")} vs ${loose.volume("b")}`);
}
