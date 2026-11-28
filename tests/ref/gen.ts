// Random sketches for the solver tests: lines, circles, arcs and loose points with random constraints of every kind,
// sizes taken from the geometry (some nudged, so there's solving to do, and some that clash). Repeatable from the seed.
import type { SketchFeature, SkConstraint, SkEntity } from "../../src/core/types";

let seed = 2026;
export function reseed(s: number) { seed = s; }
const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];

export function make(): SketchFeature {
  const points: { id: string; x: number; y: number }[] = [], entities: SkEntity[] = [], constraints: SkConstraint[] = [];
  let k = 0; const id = (p: string) => `${p}${k++}`;
  const P = (x: number, y: number) => { const p = { id: id("p"), x, y }; points.push(p); return p.id; };
  const R = () => (rnd() - 0.5) * 100;
  const nl = 2 + Math.floor(rnd() * 5), nc = Math.floor(rnd() * 3), na = Math.floor(rnd() * 3);
  let last: string | null = null;
  for (let i = 0; i < nl; i++) { const a = last && rnd() < 0.5 ? last : P(R(), R()), b = P(R(), R()); entities.push({ id: id("l"), kind: "line", p1: a, p2: b }); last = b; }
  for (let i = 0; i < nc; i++) entities.push({ id: id("c"), kind: "circle", c: P(R(), R()), r: 2 + rnd() * 15 });
  for (let i = 0; i < na; i++) {
    const cx = R(), cy = R(), r = 3 + rnd() * 15, a0 = rnd() * 6.28, a1 = a0 + 0.5 + rnd() * 4;
    entities.push({ id: id("a"), kind: "arc", c: P(cx, cy), s: P(cx + r * Math.cos(a0), cy + r * Math.sin(a0)), e: P(cx + r * Math.cos(a1), cy + r * Math.sin(a1)), r });
  }
  if (rnd() < 0.4) P(R(), R());
  const lines = entities.filter((e) => e.kind === "line") as any[], circs = entities.filter((e) => e.kind === "circle" || e.kind === "arc") as any[];
  const pt = (pid: string) => points.find((p) => p.id === pid)!;
  const len = (l: any) => Math.hypot(pt(l.p2).x - pt(l.p1).x, pt(l.p2).y - pt(l.p1).y);
  const nudge = () => (rnd() < 0.5 ? 1 : 1 + (rnd() - 0.5) * 0.2);
  const n = 2 + Math.floor(rnd() * 9);
  for (let i = 0; i < n; i++) {
    const t = pick(["coincident", "horizontal", "vertical", "parallel", "perpendicular", "collinear", "equal", "tangent", "fix", "midpoint", "onEntity", "symmetric", "distance", "hdistance", "vdistance", "radius", "diameter", "angle", "concentric"]);
    const C = (c: Partial<SkConstraint>) => constraints.push({ id: id("k"), refs: [], ...c } as SkConstraint);
    const p1 = pick(points).id, p2 = pick(points).id;
    if (t === "coincident" && p1 !== p2) C({ type: "coincident", refs: [p1, p2] });
    else if ((t === "horizontal" || t === "vertical") && lines.length) C({ type: t, refs: rnd() < 0.6 ? [pick(lines).id] : [p1, p2] });
    else if ((t === "parallel" || t === "perpendicular" || t === "collinear") && lines.length > 1) { const a = pick(lines), b = pick(lines); if (a !== b) C({ type: t, refs: [a.id, b.id] }); }
    else if (t === "equal") { if (rnd() < 0.5 && lines.length > 1) { const a = pick(lines), b = pick(lines); if (a !== b) C({ type: t, refs: [a.id, b.id] }); } else if (circs.length > 1) { const a = pick(circs), b = pick(circs); if (a !== b) C({ type: t, refs: [a.id, b.id] }); } }
    else if (t === "tangent" && circs.length) { const c = pick(circs); if (rnd() < 0.5 && lines.length) C({ type: t, refs: [pick(lines).id, c.id] }); else { const d = pick(circs); if (d !== c) C({ type: t, refs: [c.id, d.id] }); } }
    else if (t === "fix") C({ type: "fix", refs: [p1], ...(rnd() < 0.3 ? { at: [pt(p1).x + 1, pt(p1).y - 1] as [number, number] } : {}) });
    else if (t === "midpoint" && lines.length) C({ type: t, refs: [p1, pick(lines).id] });
    else if (t === "onEntity") C({ type: t, refs: [p1, rnd() < 0.5 && lines.length ? pick(lines).id : circs.length ? pick(circs).id : "axX"] });
    else if (t === "symmetric" && p1 !== p2) C({ type: t, refs: [p1, p2, rnd() < 0.5 && lines.length ? pick(lines).id : pick(points).id] });
    else if (t === "distance") {
      if (rnd() < 0.5 && lines.length) { const l = pick(lines); C({ type: t, refs: [l.id], expr: (len(l) * nudge()).toFixed(3) }); }
      else if (p1 !== p2) C({ type: t, refs: [p1, p2], expr: (Math.hypot(pt(p2).x - pt(p1).x, pt(p2).y - pt(p1).y) * nudge()).toFixed(3) });
    }
    else if ((t === "hdistance" || t === "vdistance") && p1 !== p2) { const v = t === "hdistance" ? pt(p2).x - pt(p1).x : pt(p2).y - pt(p1).y; C({ type: t, refs: [p1, p2], expr: (Math.abs(v) * nudge()).toFixed(3), ...(v < 0 ? { neg: true } : {}) }); }
    else if ((t === "radius" || t === "diameter") && circs.length) { const c = pick(circs); C({ type: t, refs: [c.id], expr: ((t === "radius" ? c.r : 2 * c.r) * nudge()).toFixed(3) }); }
    else if (t === "angle" && lines.length > 1) {
      const a = pick(lines), b = pick(lines); if (a === b) continue;
      const u = [pt(a.p2).x - pt(a.p1).x, pt(a.p2).y - pt(a.p1).y], v = [pt(b.p2).x - pt(b.p1).x, pt(b.p2).y - pt(b.p1).y];
      const deg = (Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]) * 180) / Math.PI;
      C({ type: t, refs: [a.id, b.id], expr: (Math.abs(deg) * nudge()).toFixed(3), ...(deg < 0 ? { neg: true } : {}) });
    }
    else if (t === "concentric" && circs.length > 1) { const a = pick(circs), b = pick(circs); if (a !== b) C({ type: t, refs: [a.id, b.id] }); }
  }
  return { id: "s", name: "s", type: "sketch", plane: { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] } as any, points, entities, constraints } as SketchFeature;
}
