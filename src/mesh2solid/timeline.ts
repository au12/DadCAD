// Recognised features → DadCAD timeline steps (fillets, chamfers, holes and threads on the rebuilt body).
import type { Feature, HoleFeature, PlaneDef, ThreadFeature, ThreadSpec, Vec3 } from "../core/types";
import type { Units } from "../core/expr";
import { matchThread } from "../core/threads";
import { type V3, cross, dot, sub, unit } from "./la";
import { type Recognised, niceSize } from "./features";

let seq = 0;
const fid = () => `m2s${Date.now().toString(36)}${(++seq).toString(36)}`;

/** a length as the part's units expect it */
export function lenExpr(mm: number, units: Units): string {
  if (units === "in") return `${+(mm / 25.4).toFixed(4)}`;
  return `${+mm.toFixed(3)}`;
}
const fmt = (mm: number, units: Units) => (units === "in" ? `${+(mm / 25.4).toFixed(3)} in` : `${+mm.toFixed(2)} mm`);

export interface StepInfo { feature: Feature; /** the recognised blends (region ids), holes (indices) and threads (region ids) this step stands for */ blends: number[]; holes: number[]; threads: number[] }

export function toSteps(body: string, rec: Recognised, units: Units, tol: number): StepInfo[] {
  const out: StepInfo[] = [];
  // ---- chamfers and fillets, one step per size
  for (const kind of ["chamfer", "fillet"] as const) {
    const groups = new Map<number, number[]>();
    rec.blends.forEach((b, i) => {
      if (b.kind !== kind) return;
      const s = niceSize(b.size, tol);
      (groups.get(s) ?? groups.set(s, []).get(s)!).push(i);
    });
    for (const [size, idx] of [...groups].sort((a, b) => b[0] - a[0])) {
      const edges = idx.map((i) => ({ body, p: rec.blends[i].edgePoint as Vec3 }));
      const name = `${kind === "fillet" ? "Fillet" : "Chamfer"} ${fmt(size, units)}`;
      const f = kind === "fillet"
        ? { id: fid(), name, type: "fillet", edges, faces: [], bodies: [], pickMode: "edges", radius: lenExpr(size, units) }
        : { id: fid(), name, type: "chamfer", edges, faces: [], bodies: [], pickMode: "edges", distance: lenExpr(size, units) };
      out.push({ feature: f as Feature, blends: idx.map((i) => rec.blends[i].rid), holes: [], threads: [] });
    }
  }
  // ---- holes: one step per kind of hole on one face
  const key = (h: Recognised["holes"][number]) => [h.kind, h.through, h.flat, niceSize(h.diameter, tol), h.through ? 0 : niceSize(h.depth, tol),
    h.cbDiameter && niceSize(h.cbDiameter, tol), h.cbDepth && niceSize(h.cbDepth, tol), h.csDiameter && niceSize(h.csDiameter, tol), h.csAngle && Math.round(h.csAngle),
    h.normal.map((x) => x.toFixed(4)).join(","), dot(h.origin, h.normal).toFixed(3)].join("|");
  const hg = new Map<string, number[]>();
  rec.holes.forEach((h, i) => { const k = key(h); (hg.get(k) ?? hg.set(k, []).get(k)!).push(i); });
  for (const idx of hg.values()) {
    const h0 = rec.holes[idx[0]];
    const n = unit(h0.normal);
    const t: V3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    let xDir = unit(sub(t, [n[0] * dot(t, n), n[1] * dot(t, n), n[2] * dot(t, n)]));
    if (Math.abs(n[2]) > 0.9) xDir = unit([1 - n[0] * n[0], -n[0] * n[1], -n[0] * n[2]]);
    const yDir = cross(n, xDir);
    const plane: PlaneDef = { origin: h0.origin as Vec3, xDir: xDir as Vec3, normal: n as Vec3 };
    const points = idx.map((i) => { const d = sub(rec.holes[i].origin, h0.origin); return [lenExpr(dot(d, xDir), units), lenExpr(dot(d, yDir), units)] as [string, string]; });
    const d = niceSize(h0.diameter, tol);
    const label = h0.kind === "counterbore" ? "Counterbored hole" : h0.kind === "countersink" ? "Countersunk hole" : "Hole";
    const f: HoleFeature = {
      id: fid(), name: `${label}${idx.length > 1 ? "s" : ""} Ø${fmt(d, units)}${idx.length > 1 ? ` ×${idx.length}` : ""}`, type: "hole", plane, points, kind: h0.kind, fit: "exact",
      diameter: lenExpr(d, units), depth: lenExpr(niceSize(h0.depth, tol), units), through: h0.through, flat: !h0.through && h0.flat,
      cbDiameter: lenExpr(h0.cbDiameter ? niceSize(h0.cbDiameter, tol) : d * 1.8, units), cbDepth: lenExpr(h0.cbDepth ? niceSize(h0.cbDepth, tol) : 3, units),
      csDiameter: lenExpr(h0.csDiameter ? niceSize(h0.csDiameter, tol) : d * 2, units), csAngle: `${h0.csAngle ? Math.round(h0.csAngle) : 90}`,
      tapped: false, thread: { standard: units === "in" ? "UNC" : "ISO", label: units === "in" ? "1/4-20 UNC" : "M6x1", major: "6", pitch: "1", clearance: "0.15", leftHand: false }, targets: [body],
    };
    out.push({ feature: f, blends: [], holes: idx, threads: [] });
  }
  // ---- threads
  for (const th of rec.threads) {
    // as if made with the Thread tool: the standard size it is, with the clearance it was printed with
    const m = matchThread(th, units);
    const spec: ThreadSpec = m
      ? { standard: m.standard, label: m.thread.label, major: `${m.thread.major}`, pitch: `${m.thread.pitch}`, clearance: `${m.clearance}`, leftHand: th.leftHand }
      : { standard: "custom", label: "", major: `${+th.major.toFixed(2)}`, pitch: `${+th.pitch.toFixed(3)}`, clearance: "0", leftHand: th.leftHand };
    const label = m ? m.thread.label.replace(/ fine$/, "") : `Ø${+th.major.toFixed(2)} × ${+th.pitch.toFixed(2)}`;
    const f: ThreadFeature = {
      id: fid(), name: `${th.internal ? "Internal thread" : "Thread"} ${label}${th.leftHand ? " LH" : ""}`, type: "thread", face: { body, p: th.point as Vec3, n: th.normal as Vec3 },
      spec, full: true, length: "10", offset: "0", chamfer: false,
    };
    out.push({ feature: f, blends: [], holes: [], threads: [th.rid] });
  }
  return out;
}
