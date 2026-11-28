// What stays put when a constraint is added (the `keep` wishes of solveSketch): the thing picked first where it is,
// the other's size as it was — instead of both meeting half-way and a circle growing to reach a line. Wishes give
// way to constraints: every answer still holds every constraint, and what can't stay moves as it must.
import { check, near, XY } from "./lib";
import { ensureSystemGeometry, solveSketch } from "../src/core/solver";
import type { SketchFeature, V2 } from "../src/core/types";

let n = 0;
function sketch() {
  const sk = { id: "s", name: "s", type: "sketch", plane: XY, points: [], entities: [], constraints: [] } as unknown as SketchFeature;
  ensureSystemGeometry(sk);
  const pt = (x: number, y: number) => { const id = `p${n++}`; sk.points.push({ id, x, y }); return id; };
  const ent = (e: any) => { const id = `e${n++}`; sk.entities.push({ ...e, id }); return id; };
  const con = (type: any, refs: string[], extra: any = {}) => { sk.constraints.push({ id: `c${n++}`, type, refs, ...extra }); };
  const line = (a: V2, b: V2) => ent({ kind: "line", p1: pt(...a), p2: pt(...b) });
  const circle = (c: V2, r: number) => ent({ kind: "circle", c: pt(...c), r });
  const E = (id: string) => sk.entities.find((e) => e.id === id) as any;
  const P = (id: string): V2 => { const p = sk.points.find((q) => q.id === id)!; return [p.x, p.y]; };
  const ends = (id: string): [V2, V2] => [P(E(id).p1), P(E(id).p2)];
  const len = (id: string) => { const [a, b] = ends(id); return Math.hypot(a[0] - b[0], a[1] - b[1]); };
  return { sk, pt, ent, con, line, circle, E, P, ends, len };
}
const at = (p: V2, x: number, y: number, tol = 1e-6) => Math.abs(p[0] - x) < tol && Math.abs(p[1] - y) < tol;

// ---- parallel: the first line stays, the second turns to it without changing length
{
  const { sk, line, con, ends, len, E } = sketch();
  const a = line([0, 0], [20, 0]), b = line([0, 10], [18, 14]), L = len(b);
  con("parallel", [a, b]);
  // (with no wishes both lines turn to meet half-way — the old behaviour)
  const plain = JSON.parse(JSON.stringify(sk)) as SketchFeature;
  solveSketch(plain);
  const pa = plain.points.find((p) => p.id === (plain.entities.find((e) => e.id === a) as any).p2)!;
  check("without wishes, both lines turn (the first one leaves level)", Math.abs(pa.y) > 0.1, String(pa.y));
  const r = solveSketch(sk, {}, [], { points: [E(a).p1, E(a).p2], lengths: [b] });
  check("parallel: it solves", r.ok);
  check("parallel: the line picked first hasn't moved", at(ends(a)[0], 0, 0, 1e-4) && at(ends(a)[1], 20, 0, 1e-4), JSON.stringify(ends(a)));
  check("parallel: the other is level now, as long as it was", near(ends(b)[0][1], ends(b)[1][1], 1e-6) && near(len(b), L, 1e-3), `${JSON.stringify(ends(b))} ${len(b)} vs ${L}`);
}

// ---- tangent: the circle comes to the line; it doesn't grow, and the line doesn't come to meet it
{
  const { sk, line, circle, con, ends, E, P } = sketch();
  const l = line([0, 0], [20, 0]), c = circle([10, -9], 5);
  con("tangent", [l, c]);
  const r = solveSketch(sk, {}, [], { points: [E(l).p1, E(l).p2], radii: [c] });
  check("tangent: it solves", r.ok);
  check("tangent: the line stays", at(ends(l)[0], 0, 0, 1e-4) && at(ends(l)[1], 20, 0, 1e-4), JSON.stringify(ends(l)));
  check("tangent: the circle keeps its size and moves over to touch", near(E(c).r, 5, 1e-4) && near(Math.abs(P(E(c).c)[1]), 5, 1e-4), `${E(c).r} ${JSON.stringify(P(E(c).c))}`);
}

// ---- concentric and equal: the second comes to the first; made equal, it changes size where it is
{
  const { sk, circle, con, E, P } = sketch();
  const a = circle([10, -5], 5), b = circle([40, 0], 3);
  con("concentric", [a, b]);
  solveSketch(sk, {}, [], { points: [E(a).c], radii: [a, b] });
  check("concentric: the second circle goes to the first's middle, both the size they were", at(P(E(a).c), 10, -5) && at(P(E(b).c), 10, -5) && near(E(a).r, 5, 1e-6) && near(E(b).r, 3, 1e-6), JSON.stringify([P(E(a).c), P(E(b).c), E(a).r, E(b).r]));
  const k = sketch();
  const a2 = k.circle([0, 0], 5), b2 = k.circle([40, 0], 3);
  k.con("equal", [a2, b2]);
  solveSketch(k.sk, {}, [], { points: [k.E(a2).c, k.E(b2).c], radii: [a2] });
  check("equal: the second takes the first's size, where it is", near(k.E(a2).r, 5, 1e-6) && near(k.E(b2).r, 5, 1e-6) && at(k.P(k.E(b2).c), 40, 0), JSON.stringify([k.E(a2).r, k.E(b2).r, k.P(k.E(b2).c)]));
}

// ---- a wish gives way: what was asked to stay is the only thing that can move
{
  const { sk, line, con, ends, E } = sketch();
  const a = line([0, 0], [20, 3]), b = line([0, 10], [20, 10]);
  // b is pinned in place; a is asked to stay, but only a can turn
  con("fix", [E(b).p1], { at: [0, 10] }); con("fix", [E(b).p2], { at: [20, 10] });
  con("parallel", [a, b]);
  const r = solveSketch(sk, {}, [], { points: [E(a).p1, E(a).p2], lengths: [b] });
  check("a wish gives way to a constraint: the pinned line stays, the other turns after all", r.ok && at(ends(b)[0], 0, 10) && at(ends(b)[1], 20, 10) && near(ends(a)[0][1], ends(a)[1][1], 1e-6), JSON.stringify([ends(a), ends(b)]));
}

// ---- wishes about things that aren't there are ignored
{
  const { sk, line, con, E } = sketch();
  const a = line([0, 0], [10, 1]); con("horizontal", [a]);
  const r = solveSketch(sk, {}, [], { points: ["nope", E(a).p1], radii: ["nope", a], lengths: ["nope"] });
  check("wishes naming things that aren't there do no harm", r.ok);
}
