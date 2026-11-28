// DadCAD's sketch solver (src/core/solve, bridged by src/core/solver.ts): every rule's derivatives, every kind of
// constraint the sketcher makes, the diagnosis (repeats, clashes, freedom), dragging, and speed.
import { check, near } from "./lib";
import { analyzeFreedom, dragBlockers, solveSketch } from "../src/core/solver";
import {
  Angle, ArcMidpoint, Distance, EqualLength, LineDistance, Linear, Link, MirrorMid, MirrorSquare, OnCircle, OnEllipse, OnSpline,
  Parallel, Perpendicular, Pin, TangentAt, TangentCircles, TangentLine, type Rule,
} from "../src/core/solve/rules";
import { splineBeziers } from "../src/core/spline";
import { splinePoint } from "../src/core/solve/rules";
import { SparseGram, type CSR } from "../src/core/solve/linalg";
import type { SketchFeature, SkConstraint, SkEntity, SkPoint } from "../src/core/types";

// ------------------------------------------------------------------------------------------------ derivatives
{
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const N = 24;
  const P = (i: number): [number, number] => [2 * i, 2 * i + 1];
  const cases: [string, () => Rule][] = [
    ["Pin", () => new Pin("t", 3, 1.5)],
    ["Link", () => new Link("t", 3, 7, 2)],
    ["Linear", () => new Linear("t", [0, 3, 5], [1, -0.5, -0.5], 0.2)],
    ["Distance", () => new Distance("t", P(0), P(1), 3)],
    ["EqualLength", () => new EqualLength("t", P(0), P(1), P(2), P(3))],
    ["LineDistance (signed)", () => new LineDistance("t", P(0), P(1), P(2), 0, true)],
    ["LineDistance (unsigned)", () => new LineDistance("t", P(0), P(1), P(2), 1, false)],
    ["OnCircle", () => new OnCircle("t", P(0), P(1), 20)],
    ["Parallel", () => new Parallel("t", P(0), P(1), P(2), P(3), 4)],
    ["Perpendicular", () => new Perpendicular("t", P(0), P(1), P(2), P(3), 4)],
    ["Angle", () => new Angle("t", P(0), P(1), P(2), P(3), 0.7, 4)],
    ["TangentLine", () => new TangentLine("t", P(0), P(1), P(2), 20)],
    ["TangentCircles (outside)", () => new TangentCircles("t", P(0), 20, P(1), 21, false)],
    ["TangentCircles (inside)", () => new TangentCircles("t", P(0), 20, P(1), 21, true)],
    ["TangentAt (line, line)", () => new TangentAt("t", { kind: "line", a: P(0), b: P(1) }, { kind: "line", a: P(1), b: P(2) }, 0, 3)],
    ["TangentAt (line, arc)", () => new TangentAt("t", { kind: "line", a: P(0), b: P(1) }, { kind: "arc", c: P(2), p: P(1) }, Math.PI, 3)],
    ["TangentAt (arc, arc)", () => new TangentAt("t", { kind: "arc", c: P(2), p: P(1) }, { kind: "arc", c: P(3), p: P(1) }, 0, 3)],
    ["MirrorMid", () => new MirrorMid("t", P(0), P(1), P(2), P(3))],
    ["MirrorSquare", () => new MirrorSquare("t", P(0), P(1), P(2), P(3))],
    ["OnEllipse", () => new OnEllipse("t", P(0), P(1), P(2), P(3))],
  ];
  for (const [name, make] of cases) {
    let worst = 0;
    for (let trial = 0; trial < 20; trial++) {
      const x = Float64Array.from({ length: N }, () => (rnd() - 0.5) * 20);
      x[20] = 2 + rnd() * 5; x[21] = 2 + rnd() * 5; // radii
      const rule = make(), n = rule.vars.length;
      const r = new Float64Array(rule.size), J = new Float64Array(rule.size * n);
      rule.eval(x, r, 0, J, 0);
      // sum duplicate parameters, as the solver does
      const an = new Map<number, number[]>();
      rule.vars.forEach((v, j) => { const row = an.get(v) ?? new Array(rule.size).fill(0); for (let k = 0; k < rule.size; k++) row[k] += J[k * n + j]; an.set(v, row); });
      for (const [v, row] of an) {
        const h = 1e-6, x0 = x[v], rp = new Float64Array(rule.size), rm = new Float64Array(rule.size);
        x[v] = x0 + h; rule.eval(x, rp, 0, null, 0); x[v] = x0 - h; rule.eval(x, rm, 0, null, 0); x[v] = x0;
        for (let k = 0; k < rule.size; k++) {
          let fd = (rp[k] - rm[k]) / (2 * h);
          if (name === "Angle" || name.startsWith("TangentAt")) { const d = rp[k] - rm[k]; if (Math.abs(d) > Math.PI) continue; fd = d / (2 * h); }
          worst = Math.max(worst, Math.abs(fd - row[k]) / Math.max(1, Math.abs(fd)));
        }
      }
    }
    check(`derivatives: ${name}`, worst < 1e-5, `worst relative error ${worst.toExponential(2)}`);
  }
}

// ------------------------------------------------------------------------------------------------ sketch helpers
type Ent = SkEntity;
function sk(points: [string, number, number, boolean?][], entities: Ent[], constraints: Partial<SkConstraint>[]): SketchFeature {
  return {
    id: "s", name: "s", type: "sketch", plane: { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] } as any,
    points: points.map(([id, x, y, fixed]) => ({ id, x, y, ...(fixed ? { fixed } : {}) })) as SkPoint[],
    entities, constraints: constraints.map((c, i) => ({ id: c.id ?? `c${i}`, refs: [], ...c })) as SkConstraint[],
  } as SketchFeature;
}
const pt = (s: SketchFeature, id: string) => { const p = s.points.find((q) => q.id === id)!; return [p.x, p.y]; };
const en = (s: SketchFeature, id: string) => s.entities.find((e) => e.id === id) as any;
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const L = (id: string, p1: string, p2: string): Ent => ({ id, kind: "line", p1, p2 });
const C = (id: string, c: string, r: number): Ent => ({ id, kind: "circle", c, r });
const A = (id: string, c: string, s: string, e: string, r: number): Ent => ({ id, kind: "arc", c, s, e, r });
const lineDir = (s: SketchFeature, l: string) => { const e = en(s, l), a = pt(s, e.p1), b = pt(s, e.p2); return [b[0] - a[0], b[1] - a[1]]; };
const ang = (u: number[], v: number[]) => Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
const lineDistOf = (p: number[], a: number[], b: number[]) => ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / dist(a, b);
const T = 1e-7;

function solved(name: string, s: SketchFeature, test: (s: SketchFeature) => boolean, detail = () => "") {
  const r = solveSketch(s);
  check(`solves: ${name}`, r.ok && test(s), `ok ${r.ok} ${JSON.stringify(r)} ${detail()}`);
  return r;
}

// ------------------------------------------------------------------------------------------------ every constraint
{
  // a line and loose points, deliberately off
  const base = () => [["a", 0, 0], ["b", 10, 1.3], ["c", 3, 7], ["d", 12, 9.5]] as [string, number, number][];
  solved("coincident", sk(base(), [L("l1", "a", "b")], [{ type: "coincident", refs: ["b", "c"] }]), (s) => dist(pt(s, "b"), pt(s, "c")) < T);
  solved("horizontal (line)", sk(base(), [L("l1", "a", "b")], [{ type: "horizontal", refs: ["l1"] }]), (s) => Math.abs(pt(s, "a")[1] - pt(s, "b")[1]) < T);
  solved("vertical (two points)", sk(base(), [], [{ type: "vertical", refs: ["a", "c"] }]), (s) => Math.abs(pt(s, "a")[0] - pt(s, "c")[0]) < T);
  solved("parallel", sk(base(), [L("l1", "a", "b"), L("l2", "c", "d")], [{ type: "parallel", refs: ["l1", "l2"] }]), (s) => Math.abs(Math.sin(ang(lineDir(s, "l1"), lineDir(s, "l2")))) < T);
  solved("perpendicular", sk(base(), [L("l1", "a", "b"), L("l2", "c", "d")], [{ type: "perpendicular", refs: ["l1", "l2"] }]), (s) => Math.abs(Math.cos(ang(lineDir(s, "l1"), lineDir(s, "l2")))) < T);
  solved("collinear", sk(base(), [L("l1", "a", "b"), L("l2", "c", "d")], [{ type: "collinear", refs: ["l1", "l2"] }]), (s) => Math.abs(lineDistOf(pt(s, "c"), pt(s, "a"), pt(s, "b"))) < T && Math.abs(lineDistOf(pt(s, "d"), pt(s, "a"), pt(s, "b"))) < T);
  solved("collinear sharing an end", sk(base(), [L("l1", "a", "b"), L("l2", "b", "d")], [{ type: "collinear", refs: ["l1", "l2"] }]), (s) => Math.abs(lineDistOf(pt(s, "d"), pt(s, "a"), pt(s, "b"))) < T && dist(pt(s, "a"), pt(s, "b")) > 1 && dist(pt(s, "b"), pt(s, "d")) > 1);
  solved("equal lines", sk(base(), [L("l1", "a", "b"), L("l2", "c", "d")], [{ type: "equal", refs: ["l1", "l2"] }]), (s) => Math.abs(dist(pt(s, "a"), pt(s, "b")) - dist(pt(s, "c"), pt(s, "d"))) < T);
  solved("equal circles", sk([["o1", 0, 0], ["o2", 20, 0]], [C("c1", "o1", 4), C("c2", "o2", 6)], [{ type: "equal", refs: ["c1", "c2"] }]), (s) => Math.abs(en(s, "c1").r - en(s, "c2").r) < T && Math.abs(en(s, "c1").r - 5) < T);
  solved("concentric", sk([["o1", 0, 0], ["o2", 2, 1]], [C("c1", "o1", 4), C("c2", "o2", 6)], [{ type: "concentric", refs: ["c1", "c2"] }]), (s) => dist(pt(s, "o1"), pt(s, "o2")) < T);
  solved("lock (where it is)", sk(base(), [], [{ type: "fix", refs: ["c"] }, { type: "coincident", refs: ["c", "d"] }]), (s) => dist(pt(s, "c"), [3, 7]) < T && dist(pt(s, "d"), [3, 7]) < T);
  solved("lock (at a place)", sk(base(), [], [{ type: "fix", refs: ["c"], at: [5, 5] }]), (s) => dist(pt(s, "c"), [5, 5]) < T);
  solved("midpoint of a line", sk(base(), [L("l1", "a", "b")], [{ type: "midpoint", refs: ["c", "l1"] }]), (s) => dist(pt(s, "c"), [(pt(s, "a")[0] + pt(s, "b")[0]) / 2, (pt(s, "a")[1] + pt(s, "b")[1]) / 2]) < T);
  solved("on a line", sk(base(), [L("l1", "a", "b")], [{ type: "onEntity", refs: ["c", "l1"] }]), (s) => Math.abs(lineDistOf(pt(s, "c"), pt(s, "a"), pt(s, "b"))) < T);
  solved("on the X axis", sk(base(), [], [{ type: "onEntity", refs: ["c", "axX"] }]), (s) => Math.abs(pt(s, "c")[1]) < T);
  solved("on a circle", sk([["o", 0, 0], ["p", 3, 1]], [C("c1", "o", 5)], [{ type: "onEntity", refs: ["p", "c1"] }]), (s) => Math.abs(dist(pt(s, "p"), pt(s, "o")) - en(s, "c1").r) < T);
  solved("symmetric about a point", sk(base(), [], [{ type: "symmetric", refs: ["a", "b", "c"] }]), (s) => dist([(pt(s, "a")[0] + pt(s, "b")[0]) / 2, (pt(s, "a")[1] + pt(s, "b")[1]) / 2], pt(s, "c")) < T);
  solved("symmetric about a line", sk(base(), [L("l2", "c", "d")], [{ type: "symmetric", refs: ["a", "b", "l2"] }]), (s) => {
    const m = [(pt(s, "a")[0] + pt(s, "b")[0]) / 2, (pt(s, "a")[1] + pt(s, "b")[1]) / 2], u = lineDir(s, "l2"), w = [pt(s, "b")[0] - pt(s, "a")[0], pt(s, "b")[1] - pt(s, "a")[1]];
    return Math.abs(lineDistOf(m, pt(s, "c"), pt(s, "d"))) < T && Math.abs(u[0] * w[0] + u[1] * w[1]) < T;
  });
  solved("length", sk(base(), [L("l1", "a", "b")], [{ type: "distance", refs: ["l1"], expr: "25" }]), (s) => Math.abs(dist(pt(s, "a"), pt(s, "b")) - 25) < T);
  solved("point to point", sk(base(), [], [{ type: "distance", refs: ["a", "d"], expr: "7" }]), (s) => Math.abs(dist(pt(s, "a"), pt(s, "d")) - 7) < T);
  solved("point to line", sk(base(), [L("l1", "a", "b")], [{ type: "distance", refs: ["c", "l1"], expr: "4" }]), (s) => Math.abs(Math.abs(lineDistOf(pt(s, "c"), pt(s, "a"), pt(s, "b"))) - 4) < T);
  solved("line to line (parallel)", sk(base(), [L("l1", "a", "b"), L("l2", "c", "d")], [{ type: "parallel", refs: ["l1", "l2"] }, { type: "distance", refs: ["l2", "l1"], expr: "6" }]), (s) => Math.abs(Math.abs(lineDistOf(pt(s, "c"), pt(s, "a"), pt(s, "b"))) - 6) < T);
  solved("horizontal distance", sk(base(), [], [{ type: "hdistance", refs: ["a", "c"], expr: "15" }]), (s) => Math.abs(pt(s, "c")[0] - pt(s, "a")[0] - 15) < T);
  solved("vertical distance, the other way", sk(base(), [], [{ type: "vdistance", refs: ["a", "c"], expr: "5", neg: true }]), (s) => Math.abs(pt(s, "c")[1] - pt(s, "a")[1] + 5) < T);
  solved("radius", sk([["o", 0, 0]], [C("c1", "o", 5)], [{ type: "radius", refs: ["c1"], expr: "8" }]), (s) => Math.abs(en(s, "c1").r - 8) < T);
  solved("diameter", sk([["o", 0, 0]], [C("c1", "o", 5)], [{ type: "diameter", refs: ["c1"], expr: "8" }]), (s) => Math.abs(en(s, "c1").r - 4) < T);
  solved("angle", sk(base(), [L("l1", "a", "b"), L("l2", "c", "d")], [{ type: "angle", refs: ["l1", "l2"], expr: "30" }]), (s) => Math.abs(ang(lineDir(s, "l1"), lineDir(s, "l2")) - Math.PI / 6) < T);
  solved("angle, the other way", sk(base(), [L("l1", "a", "b"), L("l2", "c", "d")], [{ type: "angle", refs: ["l1", "l2"], expr: "30", neg: true }]), (s) => Math.abs(ang(lineDir(s, "l1"), lineDir(s, "l2")) + Math.PI / 6) < T);
  solved("tangent: line and circle", sk([["a", -10, 3], ["b", 10, 4], ["o", 0, 0]], [L("l1", "a", "b"), C("c1", "o", 5)], [{ type: "tangent", refs: ["l1", "c1"] }]), (s) => Math.abs(Math.abs(lineDistOf(pt(s, "o"), pt(s, "a"), pt(s, "b"))) - en(s, "c1").r) < T);
  solved("tangent: circles outside each other", sk([["o1", 0, 0], ["o2", 12, 0]], [C("c1", "o1", 5), C("c2", "o2", 4)], [{ type: "tangent", refs: ["c1", "c2"] }]), (s) => Math.abs(dist(pt(s, "o1"), pt(s, "o2")) - en(s, "c1").r - en(s, "c2").r) < T);
  solved("tangent: circle inside another", sk([["o1", 0, 0], ["o2", 2, 0]], [C("c1", "o1", 10), C("c2", "o2", 4)], [{ type: "tangent", refs: ["c1", "c2"] }]), (s) => Math.abs(dist(pt(s, "o1"), pt(s, "o2")) - (en(s, "c1").r - en(s, "c2").r)) < T);
  {
    // a line running on into an arc at their shared end, smoothly
    const s = sk([["a", -10, 0.5], ["p", 0, 0], ["o", 0.6, 5], ["e", 5, 5]], [L("l1", "a", "p"), A("a1", "o", "p", "e", 5)], [{ type: "tangent", refs: ["l1", "a1"] }]);
    solved("tangent: line into an arc at a shared end", s, (s) => {
      const u = lineDir(s, "l1"), c = pt(s, "o"), p = pt(s, "p"), t = [-(p[1] - c[1]), p[0] - c[0]];
      return Math.abs(Math.sin(ang(u, t))) < T && Math.cos(ang(u, t)) > 0 && Math.abs(dist(p, c) - en(s, "a1").r) < T;
    });
  }
  {
    const s = sk([["o", 0, 0], ["s", 5, 0], ["e", 0, 5], ["m", 1, 1]], [A("a1", "o", "s", "e", 5)], [{ type: "midpoint", refs: ["m", "a1"] }]);
    solved("midpoint of an arc", s, (s) => {
      const c = pt(s, "o"), a0 = Math.atan2(pt(s, "s")[1] - c[1], pt(s, "s")[0] - c[0]);
      let sw = Math.atan2(pt(s, "e")[1] - c[1], pt(s, "e")[0] - c[0]) - a0; while (sw <= 0) sw += 2 * Math.PI;
      const r = en(s, "a1").r;
      return dist(pt(s, "m"), [c[0] + r * Math.cos(a0 + sw / 2), c[1] + r * Math.sin(a0 + sw / 2)]) < 1e-6;
    });
  }
  {
    // On curve, on a spline (planegcs had no equation for it: a second pass held the point where it was)
    const s = sk([["s1", 0, 0], ["s2", 10, 5], ["s3", 20, 0], ["p", 9, 9]], [{ id: "sp", kind: "spline", pts: ["s1", "s2", "s3"] } as Ent], [{ type: "onEntity", refs: ["p", "sp"] }, { type: "fix", refs: ["s1"] }, { type: "fix", refs: ["s2"] }, { type: "fix", refs: ["s3"] }]);
    solved("on a spline", s, (s) => {
      const bs = splineBeziers([pt(s, "s1"), pt(s, "s2"), pt(s, "s3")] as any, false);
      let best = Infinity; for (let k = 0; k <= 4000; k++) best = Math.min(best, dist(splinePoint(bs, k / 4000, false), pt(s, "p")));
      return best < 1e-3;
    });
    // ...where along the curve it sits is remembered, and it's one way free (sliding along), not two
    const c = s.constraints.find((k) => k.type === "onEntity")!, bs = splineBeziers([pt(s, "s1"), pt(s, "s2"), pt(s, "s3")] as any, false);
    check("on a spline: where along it is kept", c.along != null && dist(splinePoint(bs, c.along, false), pt(s, "p")) < 1e-6, String(c.along));
    const f = analyzeFreedom(s);
    check("on a spline: one way free (along the curve)", f?.dof === 1 && f.free.has("p"), JSON.stringify(f && { ...f, free: [...f.free] }));
    // dragged past the end of the part of a trimmed spline that's drawn: held at that end
    const t = sk([["s1", 0, 0], ["s2", 10, 5], ["s3", 20, 0], ["p", 5, 3.4]], [{ id: "sp", kind: "spline", pts: ["s1", "s2", "s3"], range: [0.1, 0.5] } as Ent],
      [{ type: "onEntity", refs: ["p", "sp"] }, { type: "fix", refs: ["s1"] }, { type: "fix", refs: ["s2"] }, { type: "fix", refs: ["s3"] }]);
    solveSketch(t);
    const r = solveSketch(t, {}, [{ point: "p", x: 19, y: 1 }]), tc = t.constraints.find((k) => k.type === "onEntity")!;
    check("on a trimmed spline: dragged past its end, held at the end", r.ok && near(tc.along!, 0.5, 1e-6) && dist(splinePoint(bs, 0.5, false), pt(t, "p")) < 1e-6, JSON.stringify({ r, along: tc.along, p: pt(t, "p") }));
  }
}

// ------------------------------------------------------------------------------------------------ diagnosis
const rect = (extra: Partial<SkConstraint>[] = []) => sk(
  [["a", 0, 0], ["b", 20, 0], ["c", 20, 10], ["d", 0, 10]],
  [L("l1", "a", "b"), L("l2", "b", "c"), L("l3", "c", "d"), L("l4", "d", "a")],
  [{ id: "h1", type: "horizontal", refs: ["l1"] }, { id: "h3", type: "horizontal", refs: ["l3"] }, { id: "v2", type: "vertical", refs: ["l2"] }, { id: "v4", type: "vertical", refs: ["l4"] }, ...extra],
);
{
  check("freedom: a free line has 4", analyzeFreedom(sk([["a", 0, 0], ["b", 3, 4]], [L("l", "a", "b")], []))?.dof === 4);
  const fc = analyzeFreedom(sk([["k", 0, 0]], [C("c", "k", 3)], [])), fa = analyzeFreedom(sk([["k", 0, 0], ["s", 3, 0], ["e", 0, 3]], [A("a", "k", "s", "e", 3)], []));
  check("freedom: a circle has 3, an arc 5", fc?.dof === 3 && fa?.dof === 5, `circle ${fc?.dof}, arc ${fa?.dof}`);
  const r = analyzeFreedom(rect());
  check("freedom: a rectangle has 4 (where and how big)", r?.dof === 4 && r.redundant.length === 0, JSON.stringify(r && { ...r, free: [...r.free] }));
  const r2 = analyzeFreedom(rect([{ id: "w", type: "distance", refs: ["l1"], expr: "20" }, { id: "h", type: "distance", refs: ["l2"], expr: "10" }, { id: "f", type: "fix", refs: ["a"] }]));
  check("freedom: dimensioned and locked, it's fully defined", r2?.dof === 0 && r2.free.size === 0, JSON.stringify(r2 && { ...r2, free: [...r2.free] }));
  const r3 = analyzeFreedom(rect([{ id: "f", type: "fix", refs: ["a"] }, { id: "w", type: "distance", refs: ["l1"], expr: "20" }]));
  check("freedom: locked with a width only, the far side can still move up and down", r3?.dof === 1 && !r3.free.has("a") && r3.free.has("c") && r3.free.has("d") && !r3.free.has("b"), JSON.stringify(r3 && { ...r3, free: [...r3.free] }));
  const pc = analyzeFreedom(sk([["o", 0, 0, true], ["p", 3, 4]], [C("c", "o", 5)], [{ type: "onEntity", refs: ["p", "c"] }, { type: "radius", refs: ["c"], expr: "5" }]));
  check("freedom: a point on a fixed circle can still slide round it", pc?.dof === 1 && pc.free.has("p") && !pc.free.has("c"), JSON.stringify(pc && { ...pc, free: [...pc.free] }));
}
{
  // repeats: the newest one is named, with what it repeats
  const r = solveSketch(rect([{ id: "again", type: "horizontal", refs: ["a", "b"] }]));
  check("repeat: the second Horizontal is the redundant one, and says what it repeats", r.ok && r.redundant.join() === "again" && r.redundantBy?.again?.includes("h1"), JSON.stringify(r));
  const s = sk([["a", 0, 0], ["b", 0, 0]], [], [{ id: "h", type: "horizontal", refs: ["a", "b"] }, { id: "v", type: "vertical", refs: ["a", "b"] }, { id: "j", type: "coincident", refs: ["a", "b"] }]);
  const r2 = solveSketch(s);
  check("repeat: Join after Horizontal and Vertical repeats both", r2.ok && r2.redundant.join() === "j" && ["h", "v"].every((x) => r2.redundantBy?.j?.includes(x)), JSON.stringify(r2));
  const s2 = sk([["a", 0, 0], ["b", 0, 0]], [], [{ id: "j", type: "coincident", refs: ["a", "b"] }, { id: "h", type: "horizontal", refs: ["a", "b"] }, { id: "v", type: "vertical", refs: ["a", "b"] }]);
  const r3 = solveSketch(s2);
  check("repeat: Horizontal and Vertical after a Join are both repeats (deleting both leaves it held the same)", r3.ok && r3.redundant.sort().join() === "h,v", JSON.stringify(r3));
  const r4 = solveSketch(rect([{ id: "p", type: "parallel", refs: ["l1", "l3"] }]));
  check("repeat: Parallel on two lines already horizontal", r4.ok && r4.redundant.join() === "p", JSON.stringify(r4));
  const f = analyzeFreedom(rect([{ id: "p", type: "parallel", refs: ["l1", "l3"] }]));
  check("repeat: the freedom count isn't fooled by it", f?.dof === 4 && f.redundant.join() === "p");
  // Collinear: two loose lines on one line keep 6 of their 8 freedoms (5 sharing an end); Parallel after it repeats it
  const two = (cons: Partial<SkConstraint>[], shared = false) => sk([["a", 0, 0], ["b", 10, 1], ["c", 14, 3], ["d", 24, 2]], [L("l1", "a", "b"), L("l2", shared ? "b" : "c", "d")], cons);
  const fc1 = analyzeFreedom(two([{ id: "col", type: "collinear", refs: ["l1", "l2"] }])), fc2 = analyzeFreedom(two([{ id: "col", type: "collinear", refs: ["l1", "l2"] }], true));
  check("freedom: two lines kept collinear have 6, sharing an end 5", fc1?.dof === 6 && fc2?.dof === 5, `${fc1?.dof}, ${fc2?.dof}`);
  const rc = solveSketch(two([{ id: "col", type: "collinear", refs: ["l1", "l2"] }, { id: "par", type: "parallel", refs: ["l1", "l2"] }]));
  check("repeat: Parallel on two lines already collinear", rc.ok && rc.redundant.join() === "par", JSON.stringify(rc));
}
{
  // clashes: not solved, nothing moved, and the whole set named
  const s = rect([{ id: "w1", type: "distance", refs: ["l1"], expr: "20" }, { id: "w2", type: "distance", refs: ["l3"], expr: "30" }]);
  const before = JSON.stringify(s.points.filter((p) => !p.fixed));
  const r = solveSketch(s);
  check("clash: two widths that disagree", !r.ok && ["w1", "w2"].every((x) => r.conflicting.includes(x)) && JSON.stringify(s.points.filter((p) => !p.fixed)) === before, JSON.stringify(r));
  const r2 = solveSketch(sk([["a", 0, 0]], [], [{ id: "f", type: "fix", refs: ["a"], at: [1, 1] }, { id: "hd", type: "hdistance", refs: ["o", "a"], expr: "5" }]));
  check("clash: Lock against a horizontal distance from the origin", !r2.ok && ["f", "hd"].every((x) => r2.conflicting.includes(x)), JSON.stringify(r2));
  const r3 = solveSketch(rect([{ id: "x", type: "angle", refs: ["l1", "l2"], expr: "60" }]));
  check("clash: an angle on a rectangle's corner", !r3.ok && r3.conflicting.includes("x") && r3.conflicting.some((c) => ["h1", "v2", "h3", "v4"].includes(c)), JSON.stringify(r3));
  const r4 = solveSketch(sk([["a", 0, 0], ["b", 10, 0]], [L("l", "a", "b")], [{ id: "d", type: "distance", refs: ["l"], expr: "5" }, { id: "fa", type: "fix", refs: ["a"] }, { id: "fb", type: "fix", refs: ["b"] }]));
  check("clash: a length between two locked points", !r4.ok && r4.conflicting.includes("d"), JSON.stringify(r4));
  // a length shorter than the height it has to span: stuck against each other, and both named
  const r5 = solveSketch(sk([["a", 0, 0], ["b", 3, 20]], [L("l", "a", "b")], [{ id: "v", type: "vdistance", refs: ["a", "b"], expr: "20" }, { id: "d", type: "distance", refs: ["l"], expr: "15" }]));
  check("clash: a length shorter than its height", !r5.ok && ["v", "d"].every((x) => r5.conflicting.includes(x)), JSON.stringify(r5));
  // circles made concentric, then asked to touch from outside: only if both shrank to nothing
  const r6 = solveSketch(sk([["k1", 0, 0], ["k2", 12, 0]], [C("c1", "k1", 5), C("c2", "k2", 7)], [{ id: "t", type: "tangent", refs: ["c1", "c2"] }, { id: "cc", type: "concentric", refs: ["c1", "c2"] }]));
  check("clash: concentric circles can't touch from outside", !r6.ok && ["t", "cc"].every((x) => r6.conflicting.includes(x)), JSON.stringify(r6));
}
{
  // never "solved" by squashing: a zero-length line points every way at once, so it would meet almost anything
  const r = solveSketch(sk([["a", 0, 0], ["b", 10, 0], ["m", 3, 4]], [L("l", "a", "b")], [{ id: "mid", type: "midpoint", refs: ["a", "l"] }]));
  check("squash: a line's own end as its midpoint is refused, naming it and the line", !r.ok && r.conflicting.includes("mid") && r.squashed?.includes("l"), JSON.stringify(r));
  const r2 = solveSketch(sk([["a", 0, 0], ["b", 10, 0], ["c", 0, 5], ["d", 8, 9]], [L("l1", "a", "b"), L("l2", "c", "d")], [{ id: "par", type: "parallel", refs: ["l1", "l2"] }, { id: "per", type: "perpendicular", refs: ["l1", "l2"] }]));
  check("squash: Parallel and Perpendicular on the same two lines clash (not one line squashed to fit)", !r2.ok && ["par", "per"].every((x) => r2.conflicting.includes(x)), JSON.stringify(r2));
  // a line whose ends the constraints join can't give a direction: what leans on it is named with what joined it
  const r3 = solveSketch(sk([["a", 0, 0], ["b", 10, 0], ["c", 0, 5], ["d", 8, 9]], [L("l1", "a", "b"), L("l2", "c", "d")], [{ id: "j", type: "coincident", refs: ["a", "b"] }, { id: "par", type: "parallel", refs: ["l1", "l2"] }]));
  // a line made upright whose end is already on a level line through its other end: the links alone would merge it shut,
  // and that passed for solved (found by the planegcs comparison, v0.25.1)
  const ru = solveSketch(sk([["a", 1.5, -11.4], ["b", -3.4, -11.4], ["c", -45, -11.4]], [L("l2", "a", "b"), L("l4", "b", "c")], [{ id: "on", type: "onEntity", refs: ["a", "l4"] }, { id: "h", type: "horizontal", refs: ["l4"] }, { id: "v", type: "vertical", refs: ["l2"] }]));
  check("squash: a line made upright with its end on a level line through its other end is refused, not merged shut", !ru.ok && ru.conflicting.length > 0 && !!ru.squashed?.includes("l2"), JSON.stringify(ru));
  // a rectangle's top put on the line of its bottom: only by flattening its sides to nothing — refused, and said
  const rf = solveSketch(rect([{ id: "col", type: "collinear", refs: ["l1", "l3"] }]));
  check("squash: Collinear on a rectangle's opposite sides is refused, not flattened", !rf.ok && rf.conflicting.includes("col"), JSON.stringify(rf));
  check("squash: Parallel to a line squashed by a Join", !r3.ok && ["j", "par"].every((x) => r3.conflicting.includes(x)), JSON.stringify(r3));
  // ...but joining a line's ends on purpose is the user's call (the sketcher warns about it)
  const r4 = solveSketch(sk([["a", 0, 0], ["b", 10, 0]], [L("l", "a", "b")], [{ id: "j", type: "coincident", refs: ["a", "b"] }]));
  check("squash: a Join the user asked for still solves", r4.ok, JSON.stringify(r4));
}
{
  // a point mirrored about one of its own pair is a Join: it takes 2 freedoms (planegcs counts 1)
  const f = analyzeFreedom(sk([["a", 0, 0], ["b", 0, 0]], [], [{ id: "s", type: "symmetric", refs: ["a", "b", "b"] }]));
  check("freedom: two points mirrored about one of them take 2 (they're one point)", f?.dof === 2, JSON.stringify(f && { ...f, free: [...f.free] }));
  const f2 = analyzeFreedom(sk([["a", 0, 0], ["b", 10, 0]], [L("l", "a", "b")], [{ id: "on", type: "onEntity", refs: ["b", "l"] }]));
  check("freedom: a line's own end put on it takes nothing (and is a repeat)", f2?.dof === 4 && f2.redundant.includes("on"), JSON.stringify(f2 && { ...f2, free: [...f2.free] }));
  const f3 = analyzeFreedom(sk([["a", 0, 0], ["b", 10, 0], ["p", 4, 0], ["q", 4, 0]], [L("l", "a", "b")], [{ id: "m", type: "symmetric", refs: ["p", "q", "l"] }, { id: "on", type: "onEntity", refs: ["p", "l"] }]));
  check("freedom: a point mirrored about a line it's on is its own mirror (2 for the mirror, 1 for being on it)", f3?.dof === 5, JSON.stringify(f3 && { ...f3, free: [...f3.free] }));
  // a line can't be parallel to a horizontal one and rise 2 mm along its length — except a hundred million mm out
  const r = solveSketch(sk([["a", 0, 0], ["b", 10, 0], ["c", 0, 5], ["d", 8, 7]], [L("l1", "a", "b"), L("l2", "c", "d")], [{ id: "h", type: "horizontal", refs: ["l1"] }, { id: "par", type: "parallel", refs: ["l1", "l2"] }, { id: "v", type: "vdistance", refs: ["c", "d"], expr: "2" }]));
  check("clash: parallel to a horizontal line but rising — not solved by running off to infinity", !r.ok && ["h", "par", "v"].every((x) => r.conflicting.includes(x)), JSON.stringify(r));
}
{
  // a line's end pulled straight through its other end (here, onto another line's midpoint, the angle between them
  // kept): moving that end alone would squash the line on the way and lose its direction — it has to move whole
  const s = sk([["p0", -10.57, 43.24], ["p1", -8.98, -49.66], ["p3", 44.22, -23.66], ["p4", -42.81, -25.14], ["p6", 38.86, 33.46], ["p7", 19.13, 15.57], ["p9", -12.17, -51.11]],
    [L("l2", "p0", "p1"), L("l5", "p3", "p4"), L("l8", "p6", "p7")],
    [{ type: "vdistance", refs: ["p6", "p9"], expr: "84.566", neg: true }, { type: "angle", refs: ["l8", "l2"], expr: "48.771" }, { type: "perpendicular", refs: ["l2", "l5"] }, { type: "midpoint", refs: ["p6", "l2"] }]);
  const r = solveSketch(s);
  check("solve: a line moved whole when its end has to pass through the other", r.ok && dist(pt(s, "p6"), [(pt(s, "p0")[0] + pt(s, "p1")[0]) / 2, (pt(s, "p0")[1] + pt(s, "p1")[1]) / 2]) < 1e-6, JSON.stringify(r));
}

// ------------------------------------------------------------------------------------------------ dragging
{
  const s = sk([["p", 0, 0]], [], []);
  solveSketch(s, {}, [{ point: "p", x: 5, y: 3 }]);
  check("drag: a free point goes where it's dragged", dist(pt(s, "p"), [5, 3]) < 1e-9);
  const s2 = sk([["a", 0, 0], ["b", 10, 0], ["p", 3, 0]], [L("l", "a", "b")], [{ type: "onEntity", refs: ["p", "l"] }, { type: "fix", refs: ["a"] }, { type: "fix", refs: ["b"] }]);
  solveSketch(s2, {}, [{ point: "p", x: 6, y: 4 }]);
  check("drag: a point on a locked line slides along it to the nearest spot", dist(pt(s2, "p"), [6, 0]) < 1e-6, JSON.stringify(pt(s2, "p")));
  const s3 = rect([{ type: "fix", refs: ["a"] }]);
  solveSketch(s3, {}, [{ point: "c", x: 30, y: 15 }]);
  check("drag: a rectangle's corner resizes it, the locked corner stays", dist(pt(s3, "c"), [30, 15]) < 1e-6 && dist(pt(s3, "a"), [0, 0]) < 1e-9 && Math.abs(pt(s3, "b")[1]) < 1e-9 && Math.abs(pt(s3, "d")[0]) < 1e-9);
  const s4 = rect([{ type: "fix", refs: ["a"] }, { type: "distance", refs: ["l1"], expr: "20" }, { type: "distance", refs: ["l2"], expr: "10" }]);
  const r4 = solveSketch(s4, {}, [{ point: "c", x: 30, y: 15 }]);
  check("drag: a fully defined shape doesn't move", r4.ok && dist(pt(s4, "c"), [20, 10]) < 1e-6);
  const s5 = sk([["a", 0, 0], ["b", 10, 0]], [L("l", "a", "b")], [{ type: "fix", refs: ["a"] }, { type: "distance", refs: ["l"], expr: "10" }]);
  solveSketch(s5, {}, [{ point: "b", x: 0, y: 20 }]);
  check("drag: a fixed-length line swings round its locked end towards the pointer", dist(pt(s5, "b"), [0, 10]) < 1e-6, JSON.stringify(pt(s5, "b")));
  const s6 = sk([["a", 0, 0], ["b", 10, 0], ["c", 30, 0], ["d", 40, 0]], [L("l1", "a", "b"), L("l2", "c", "d")], []);
  solveSketch(s6, {}, [{ point: "b", x: 12, y: 3 }]);
  check("drag: nothing else moves when nothing ties it", dist(pt(s6, "c"), [30, 0]) < 1e-12 && dist(pt(s6, "d"), [40, 0]) < 1e-12 && dist(pt(s6, "a"), [0, 0]) < 1e-12);
  const s7 = sk([["a", 0, 0], ["b", 10, 0]], [L("l", "a", "b")], [{ id: "len", type: "distance", refs: ["l"], expr: "10" }, { id: "fa", type: "fix", refs: ["a"] }]);
  const bl = dragBlockers(s7, {}, [{ point: "b", x: 25, y: 0 }], ["fa", "len"]);
  check("drag: what holds it back (the length)", bl.blockers[0] === "len" && near(bl.lag, 15, 1e-3), JSON.stringify(bl));
}

// ------------------------------------------------------------------------------------------------ sparse algebra
{
  // the sparse factorisation (envelope Cholesky in a bandwidth-reducing order) against a plain dense solve, on random
  // sparse systems both ways round (fewer equations than unknowns, and more)
  let seed = 3; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let worstErr = 0;
  for (let t = 0; t < 200; t++) {
    const m = 2 + Math.floor(rnd() * 25), n = 2 + Math.floor(rnd() * 25), dual = m <= n;
    const ptr = [0], cols: number[] = [], vals: number[] = [];
    for (let i = 0; i < m; i++) {
      const used = new Set<number>(); for (let k = 0; k < 1 + Math.floor(rnd() * 4); k++) used.add(Math.floor(rnd() * n));
      for (const c of used) { cols.push(c); vals.push(rnd() * 2 - 1); }
      ptr.push(cols.length);
    }
    const A: CSR = { m, n, ptr: Int32Array.from(ptr), cols: Int32Array.from(cols), vals: Float64Array.from(vals) };
    const size = dual ? m : n, lambda = 0.1 + rnd();
    // dense G = AAᵀ + λI (or AᵀA + λI)
    const D = new Float64Array(m * n); for (let i = 0; i < m; i++) for (let k = ptr[i]; k < ptr[i + 1]; k++) D[i * n + cols[k]] = vals[k];
    const G = new Float64Array(size * size);
    for (let i = 0; i < size; i++) for (let j = 0; j < size; j++) {
      let v = i === j ? lambda : 0;
      if (dual) for (let c = 0; c < n; c++) v += D[i * n + c] * D[j * n + c]; else for (let r = 0; r < m; r++) v += D[r * n + i] * D[r * n + j];
      G[i * size + j] = v;
    }
    const b = Float64Array.from({ length: size }, () => rnd() - 0.5), x = new Float64Array(size);
    const S = new SparseGram(A, dual); S.factor(lambda); S.solve(b, x);
    // residual of the dense system
    for (let i = 0; i < size; i++) { let v = -b[i]; for (let j = 0; j < size; j++) v += G[i * size + j] * x[j]; worstErr = Math.max(worstErr, Math.abs(v)); }
  }
  check("sparse algebra: the sparse factorisation solves exactly what a dense one would", worstErr < 1e-10, `worst residual ${worstErr}`);
}

// ------------------------------------------------------------------------------------------------ stability and speed
{
  const s = rect([{ type: "fix", refs: ["a"] }, { type: "distance", refs: ["l1"], expr: "20" }]);
  solveSketch(s); const once = JSON.stringify(s.points); solveSketch(s);
  check("solving a solved sketch changes nothing", JSON.stringify(s.points) === once);
  // n rectangles in a row, each dimensioned, with a circle inside, tied to the one before
  const big = (n: number) => {
    const P: [string, number, number][] = [], E: Ent[] = [], K: Partial<SkConstraint>[] = [];
    for (let r = 0; r < n; r++) {
      const x = r * 30, q = [`p${r}a`, `p${r}b`, `p${r}c`, `p${r}d`];
      P.push([q[0], x, 0], [q[1], x + 20, 0.3], [q[2], x + 20.2, 10], [q[3], x - 0.1, 10.4], [`o${r}`, x + 10, 5]);
      E.push(L(`l${r}a`, q[0], q[1]), L(`l${r}b`, q[1], q[2]), L(`l${r}c`, q[2], q[3]), L(`l${r}d`, q[3], q[0]), C(`c${r}`, `o${r}`, 3));
      K.push({ type: "horizontal", refs: [`l${r}a`] }, { type: "horizontal", refs: [`l${r}c`] }, { type: "vertical", refs: [`l${r}b`] }, { type: "vertical", refs: [`l${r}d`] },
        { type: "distance", refs: [`l${r}a`], expr: "20" }, { type: "distance", refs: [`l${r}b`], expr: "10" }, { type: "diameter", refs: [`c${r}`], expr: "6" },
        { type: "tangent", refs: [`l${r}a`, `c${r}`] }, { type: "angle", refs: [`l${r}a`, `l${r}b`], expr: "90" });
      if (r) K.push({ type: "hdistance", refs: [`p${r - 1}a`, q[0]], expr: "30" }, { type: "horizontal", refs: [`p${r - 1}a`, q[0]] });
    }
    K.push({ type: "fix", refs: ["p0a"] });
    return sk(P, E, K.map((k, i) => ({ id: `k${i}`, ...k })));
  };
  for (const n of [20, 60]) {
    const s1 = big(n);
    let t = performance.now(); const r = solveSketch(s1); const solveMs = performance.now() - t;
    t = performance.now(); const f = analyzeFreedom(s1); const freeMs = performance.now() - t;
    const s2 = big(n); solveSketch(s2);
    t = performance.now(); for (let k = 0; k < 10; k++) solveSketch(s2, {}, [{ point: `o${n - 1}`, x: n * 30 - 18 + k * 0.1, y: 6 }]); const dragMs = (performance.now() - t) / 10;
    console.log(`    (${n * 5} shapes, ${s1.constraints.length} constraints: solve ${solveMs.toFixed(1)} ms, freedom ${freeMs.toFixed(1)} ms, a drag step ${dragMs.toFixed(1)} ms)`);
    // each rectangle's angle repeats its horizontal and vertical sides: one repeat per rectangle, and the circles are left to slide along their lines
    check(`big sketch (${n * 5} shapes): solved and diagnosed`, r.ok && f != null && f.redundant.length === n && f.dof === n, JSON.stringify({ ok: r.ok, dof: f?.dof, red: f?.redundant.length }));
    check(`big sketch (${n * 5} shapes): fast (solve + freedom + drag step under 120 ms)`, solveMs + freeMs + dragMs < 120, `${solveMs.toFixed(0)} + ${freeMs.toFixed(0)} + ${dragMs.toFixed(0)} ms`);
    // a clash added to the big sketch is found and named quickly too (it takes every fallback before saying so)
    for (const [what, k] of [["a second length", { type: "distance", refs: [`l${n >> 1}b`], expr: "12" }], ["an angle against its square corner", { type: "angle", refs: [`l${n >> 1}a`, `l${n >> 1}b`], expr: "80" }]] as const) {
      const s3 = big(n); solveSketch(s3);
      s3.constraints.push({ id: "clash", ...k } as SkConstraint);
      t = performance.now(); const rc = solveSketch(s3); const clashMs = performance.now() - t;
      console.log(`    (${n * 5} shapes, clash with ${what}: named in ${clashMs.toFixed(1)} ms — ${rc.conflicting.join(", ")})`);
      check(`big sketch (${n * 5} shapes): clash with ${what} named, fast`, !rc.ok && rc.conflicting.includes("clash") && clashMs < 400, `${clashMs.toFixed(0)} ms ${JSON.stringify(rc)}`);
    }
  }
}
