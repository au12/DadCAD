// Measures how far each sketch constraint is from holding, straight from the geometry — independent of any solver.
// Used by the solver tests to check answers.
import type { SketchFeature } from "../../src/core/types";

/** how far the worst constraint is from holding, measured directly from the geometry (mm-like; independent of both solvers) */
export function worst(s: SketchFeature, start: SketchFeature): number {
  const P = (id: string) => { const p = s.points.find((q) => q.id === id); return p ? [p.x, p.y] : null; };
  const E = (id: string) => s.entities.find((e) => e.id === id) as any;
  const d = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const ends = (e: any) => (e?.kind === "line" ? [P(e.p1)!, P(e.p2)!] : null);
  const ldist = (p: number[], a: number[], b: number[]) => ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / Math.max(1e-12, d(a, b));
  const ang = (u: number[], v: number[]) => Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
  const dir = (l: number[][]) => [l[1][0] - l[0][0], l[1][1] - l[0][1]];
  const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
  const ctr = (e: any) => (e && (e.kind === "circle" || e.kind === "arc") ? P(e.c) : null);
  let w = 0;
  // an arc's own ends stay on it
  for (const e of s.entities as any[]) if (e.kind === "arc") w = Math.max(w, Math.abs(d(P(e.s)!, P(e.c)!) - e.r), Math.abs(d(P(e.e)!, P(e.c)!) - e.r));
  for (const c of s.constraints) {
    const [a, b, x] = c.refs, ea = E(a), eb = E(b), v = c.value ?? 0;
    let r = 0;
    switch (c.type) {
      case "coincident": r = d(P(a)!, P(b)!); break;
      case "concentric": r = d(ctr(ea)!, ctr(eb)!); break;
      case "horizontal": case "vertical": { const k = c.type === "horizontal" ? 1 : 0, l = ends(ea) ?? [P(a)!, P(b)!]; r = Math.abs(l[1][k] - l[0][k]); break; }
      case "parallel": { const u = dir(ends(ea)!), t = dir(ends(eb)!); r = Math.abs(Math.sin(ang(u, t))) * Math.min(Math.hypot(u[0], u[1]), Math.hypot(t[0], t[1])); break; }
      case "collinear": { const l = ends(ea)! as [number[], number[]], m = ends(eb)!; r = Math.max(Math.abs(ldist(m[0], ...l)), Math.abs(ldist(m[1], ...l))); break; }
      case "perpendicular": { const u = dir(ends(ea)!), t = dir(ends(eb)!); r = Math.abs(Math.cos(ang(u, t))) * Math.min(Math.hypot(u[0], u[1]), Math.hypot(t[0], t[1])); break; }
      case "equal": r = ea.kind === "line" ? Math.abs(d(...(ends(ea) as [number[], number[]])) - d(...(ends(eb) as [number[], number[]]))) : Math.abs(ea.r - eb.r); break;
      case "tangent": {
        let [l, cc] = [ea, eb]; if (cc.kind === "line") [l, cc] = [cc, l];
        if (l.kind === "line") r = Math.abs(Math.abs(ldist(P(cc.c)!, ...(ends(l) as [number[], number[]]))) - cc.r);
        else { const dd = d(P(l.c)!, P(cc.c)!); r = Math.min(Math.abs(dd - l.r - cc.r), Math.abs(dd - Math.abs(l.r - cc.r))); }
        break;
      }
      case "fix": { const p0 = start.points.find((q) => q.id === a)!; r = d(P(a)!, c.at ?? [p0.x, p0.y]); break; }
      case "midpoint": { const l = ends(eb)!; r = d(P(a)!, [(l[0][0] + l[1][0]) / 2, (l[0][1] + l[1][1]) / 2]); break; }
      case "onEntity": r = eb.kind === "line" ? Math.abs(ldist(P(a)!, ...(ends(eb) as [number[], number[]]))) : Math.abs(d(P(a)!, P(eb.c)!) - eb.r); break;
      case "symmetric": {
        const p = P(a)!, q = P(b)!, m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        if (P(x)) r = d(m, P(x)!); else { const l = ends(E(x))!, u = dir(l); r = Math.abs(ldist(m, l[0], l[1])) + Math.abs(((q[0] - p[0]) * u[0] + (q[1] - p[1]) * u[1]) / Math.max(1e-12, Math.hypot(u[0], u[1]))); }
        break;
      }
      case "distance": { const l = ends(ea); r = l && !b ? Math.abs(d(l[0], l[1]) - v) : Math.abs(d(P(a)!, P(b)!) - v); break; }
      case "hdistance": r = Math.abs(P(b)![0] - P(a)![0] - (c.neg ? -v : v)); break;
      case "vdistance": r = Math.abs(P(b)![1] - P(a)![1] - (c.neg ? -v : v)); break;
      case "radius": r = Math.abs(ea.r - v); break;
      case "diameter": r = Math.abs(2 * ea.r - v); break;
      case "angle": { const u = dir(ends(ea)!), t = dir(ends(eb)!); r = Math.abs(wrap(ang(u, t) - ((c.neg ? -1 : 1) * v * Math.PI) / 180)) * Math.min(Math.hypot(u[0], u[1]), Math.hypot(t[0], t[1])); break; }
    }
    w = Math.max(w, r);
  }
  return w;
}


/** the same, per constraint (id → how far off) */
export function each(s: SketchFeature, start: SketchFeature): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of s.constraints) out[c.id] = worst({ ...s, constraints: [c], entities: s.entities.filter((e) => e.kind !== "arc" || c.refs.includes(e.id)) }, start);
  return out;
}

/** does the answer squash a line to a point or a circle/arc to nothing that wasn't so at the start, or lean on a line
 *  the constraints squash for a direction? (a "solution" that meets the rules only by collapsing geometry — a
 *  zero-length line points every way at once) */
export function collapsed(s: SketchFeature, start: SketchFeature): boolean {
  const pts = (k: SketchFeature) => new Map(k.points.map((p) => [p.id, p]));
  const P = pts(s), P0 = pts(start);
  let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  for (const p of start.points) { lo = [Math.min(lo[0], p.x), Math.min(lo[1], p.y)]; hi = [Math.max(hi[0], p.x), Math.max(hi[1], p.y)]; }
  const min = 1e-6 * Math.max(1, Math.hypot(hi[0] - lo[0], hi[1] - lo[1]));
  const len = (M: Map<string, any>, e: any) => Math.hypot(M.get(e.p2).x - M.get(e.p1).x, M.get(e.p2).y - M.get(e.p1).y);
  const e0 = new Map(start.entities.map((e) => [e.id, e as any]));
  // lines the constraints themselves shut (ends joined, or both horizontal and vertical) were asked for
  const uf = (m: Map<string, string>) => { const f = (a: string): string => { const p = m.get(a) ?? a; return p === a ? a : f(p); }; return { f, join: (a: string, b: string) => m.set(f(a), f(b)) }; };
  const X = uf(new Map()), Y = uf(new Map());
  const ends = (c: any) => { const e = e0.get(c.refs[0]); return c.refs.length === 1 && e?.kind === "line" ? [e.p1, e.p2] : c.refs.slice(0, 2); };
  for (const c of start.constraints as any[]) {
    if (c.type === "coincident") { X.join(c.refs[0], c.refs[1]); Y.join(c.refs[0], c.refs[1]); }
    if (c.type === "horizontal") { const [a, b] = ends(c); Y.join(a, b); }
    if (c.type === "vertical") { const [a, b] = ends(c); X.join(a, b); }
  }
  const shut = (e: any) => X.f(e.p1) === X.f(e.p2) && Y.f(e.p1) === Y.f(e.p2);
  // ...but a constraint that takes a direction from such a line can't mean anything (parallel to a point?)
  const dirOf = (c: any): string[] => {
    const lines = (ids: string[]) => ids.filter((id) => e0.get(id)?.kind === "line");
    switch (c.type) {
      case "parallel": case "perpendicular": case "collinear": case "angle": case "tangent": return lines(c.refs);
      case "onEntity": case "distance": return c.refs.length === 2 ? lines([c.refs[1]]) : [];
      case "symmetric": return lines([c.refs[2]]);
      default: return [];
    }
  };
  if ((start.constraints as any[]).some((c) => dirOf(c).some((id) => shut(e0.get(id))))) return true;
  return s.entities.some((e: any) => e.kind === "line" ? len(P, e) < min && len(P0, e) >= min && !shut(e) : (e.kind === "circle" || e.kind === "arc") && e.r < min && e0.get(e.id).r >= min);
}
