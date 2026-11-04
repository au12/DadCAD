// Construction geometry: planes, axes and points worked out from what they were built on (origin planes and axes,
// model faces / edges / corners, other construction geometry) — against the model as it is at that point in the
// timeline, so they follow the model when it changes.
import * as R from "replicad";
import { evaluate, type EvalCtx } from "../core/expr";
import type { ConstructFeature, ConstructGeom, GeoRef, PlaneDef, Vec3 } from "../core/types";
import { STD_PLANES } from "../core/types";
import { add, cross, dot, norm, planeFromNormal, scale, sub } from "../core/vec";
import { anyPerp, bboxOf, faceNormal, nearestEdge, nearestFace } from "./engine";

type Shape = R.Shape3D;
type State = Map<string, { shape: Shape }>;
type Cons = Map<string, ConstructGeom>;

const len = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
const mid = (a: Vec3, b: Vec3): Vec3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const r6 = (v: Vec3) => v.map((x) => +x.toFixed(6)) as Vec3;
/** rotate v about unit axis a by deg degrees */
function rot(v: Vec3, a: Vec3, deg: number): Vec3 {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), d = dot(a, v), cr = cross(a, v);
  return [v[0] * c + cr[0] * s + a[0] * d * (1 - c), v[1] * c + cr[1] * s + a[1] * d * (1 - c), v[2] * c + cr[2] * s + a[2] * d * (1 - c)];
}
/** the part of v square to unit d */
const perp = (v: Vec3, d: Vec3) => sub(v, scale(d, dot(v, d)));
/** a sensible "across" direction square to d: up if it can be, else towards the front, else along X */
function across(d: Vec3): Vec3 {
  for (const c of [[0, 0, 1], [0, -1, 0], [1, 0, 0]] as Vec3[]) if (Math.abs(dot(c, d)) < 0.9) return norm(perp(c, d));
  return anyPerp(d);
}
const project = (p: Vec3, o: Vec3, n: Vec3) => sub(p, scale(n, dot(sub(p, o), n)));

/**
 * The flat face a reference means now: the one facing the way it did (nearest the point it was on) — so a plane
 * built on a face follows it when the part gets taller or shorter, like a sketch on a face does.
 */
function flatFace(s: Shape, p: Vec3, n?: Vec3): R.Face {
  if (n) {
    const v = R.makeVertex(p), nn = norm(n);
    let best: R.Face | null = null, bd = Infinity;
    for (const exact of [true, false]) {
      for (const fc of s.faces) {
        if (fc.geomType !== "PLANE") continue;
        let fn: Vec3; try { fn = faceNormal(fc); } catch { continue; }
        const d0 = dot(fn, nn);
        if (exact ? d0 < 0.9999 : Math.abs(d0) < 0.9999) continue;
        let d: number; try { d = R.measureDistanceBetween(v, fc); } catch { continue; }
        if (d < bd) { bd = d; best = fc; }
      }
      if (best) return best;
    }
  }
  const fc = nearestFace(s, p);
  if (!fc) throw new Error("A face it was built on was not found (the model changed?)");
  if (fc.geomType !== "PLANE") throw new Error("Pick a flat face");
  return fc;
}

/** everything on screen at this point: where it is and how big (sizes what's drawn) */
function modelBox(state: State): { c: Vec3; d: number } | null {
  let lo: Vec3 | null = null, hi: Vec3 | null = null;
  for (const b of state.values()) {
    try {
      const [a, z] = bboxOf(b.shape);
      lo = lo ? [Math.min(lo[0], a[0]), Math.min(lo[1], a[1]), Math.min(lo[2], a[2])] : a;
      hi = hi ? [Math.max(hi[0], z[0]), Math.max(hi[1], z[1]), Math.max(hi[2], z[2])] : z;
    } catch { /* */ }
  }
  return lo && hi ? { c: mid(lo, hi), d: len(sub(hi, lo)) } : null;
}

interface PlaneHit { pl: PlaneDef; at: Vec3; size?: number }
interface LineHit { o: Vec3; d: Vec3; at?: Vec3; size?: number; /** a model face it lies along (Plane at Angle starts flat on it), and which side of the line that face is */ n0?: Vec3; side?: Vec3 }

export function resolveConstruct(f: ConstructFeature, state: State, cons: Cons, ctx: EvalCtx): ConstructGeom {
  const E = (x: string | undefined) => evaluate(x || "0", ctx);
  const A = (x: string | undefined) => evaluate(x || "0", { ...ctx, angle: true });
  const box = modelBox(state);
  const S = Math.min(400, Math.max(20, (box?.d ?? 30) * 0.6)); // default drawing size
  const centre = box?.c ?? [0, 0, 0];
  const body = (r: { body: string }) => {
    const b = state.get(r.body);
    if (!b) throw new Error("A body it was built on is gone");
    return b.shape;
  };
  const other = (id: string) => {
    const g = cons.get(id);
    if (!g) throw new Error("The construction geometry it was built on is gone (or comes later in the timeline)");
    return g;
  };
  const need = (i: number, what: string) => { const r = f.refs[i]; if (!r) throw new Error(`Pick ${what}`); return r; };

  const plane = (r: GeoRef): PlaneHit => {
    if (r.kind === "std") { const pl = { ...STD_PLANES[r.name], label: undefined }; return { pl, at: project(centre, pl.origin, pl.normal) }; }
    if (r.kind === "construct") {
      const g = other(r.id);
      if (g.kind !== "plane") throw new Error("Pick a plane there, not an axis or a point");
      return { pl: g.plane, at: g.at, size: g.size };
    }
    if (r.kind === "face") {
      const fc = flatFace(body(r), r.p, r.n);
      const c = fc.center.toTuple() as Vec3, n = faceNormal(fc, c);
      // the same sideways direction a sketch made straight on the face gets (so X reads the same way)
      const x = planeFromNormal(c, n).xDir;
      const [lo, hi] = bboxOf(fc as any);
      return { pl: { origin: r6(c), xDir: r6(x), normal: r6(n) }, at: c, size: Math.max(10, len(sub(hi, lo)) * 1.05) };
    }
    throw new Error("Pick a flat face, an origin plane or a construction plane");
  };
  const line = (r: GeoRef): LineHit => {
    if (r.kind === "stdAxis") {
      const d: Vec3 = r.name === "X" ? [1, 0, 0] : r.name === "Y" ? [0, 1, 0] : [0, 0, 1];
      return { o: [0, 0, 0], d, n0: r.name === "Z" ? [0, -1, 0] : [0, 0, 1] };
    }
    if (r.kind === "construct") {
      const g = other(r.id);
      if (g.kind !== "axis") throw new Error("Pick an axis there, not a plane or a point");
      return { o: g.origin, d: g.dir, at: g.at, size: g.size };
    }
    if (r.kind === "edge") {
      const s = body(r), e = nearestEdge(s, r.p);
      if (!e) throw new Error("An edge it was built on was not found (the model changed?)");
      if (e.geomType === "LINE") {
        const a = e.startPoint.toTuple() as Vec3, b = e.endPoint.toTuple() as Vec3, d = norm(sub(b, a));
        // the flat face the edge borders (facing most upwards): a plane at an angle starts lying on it
        let n0: Vec3 | undefined, side: Vec3 | undefined;
        try {
          const fs = s.faces.filter((fc) => fc.geomType === "PLANE" && fc.edges.some((x) => x.isSame(e)));
          const top = fs.map((fc) => ({ fc, n: faceNormal(fc) })).sort((p, q) => q.n[2] - p.n[2])[0];
          if (top) { n0 = top.n; side = norm(perp(sub(top.fc.center.toTuple() as Vec3, a), d)); }
        } catch { /* */ }
        return { o: a, d, at: mid(a, b), size: Math.max(10, e.length * 1.4), n0, side };
      }
      if (e.geomType === "CIRCLE") {
        // a round edge (the rim of a hole or a boss): the line through its centre, square to it
        const c = (e as any)._geomAdaptor().Circle();
        const l = c.Location(), ax = c.Axis().Direction();
        const o: Vec3 = [l.X(), l.Y(), l.Z()];
        return { o, d: norm([ax.X(), ax.Y(), ax.Z()]), at: o, size: Math.max(10, c.Radius() * 4) };
      }
      throw new Error("Pick a straight edge, or the round edge of a hole");
    }
    if (r.kind === "face") {
      const fc = nearestFace(body(r), r.p);
      if (!fc) throw new Error("A face it was built on was not found (the model changed?)");
      const t = fc.geomType;
      if (t === "CYLINDRE" || t === "CONE") {
        const g = (fc as any)._geomAdaptor();
        const ax = (t === "CYLINDRE" ? g.Cylinder() : g.Cone()).Axis();
        const o: Vec3 = [ax.Location().X(), ax.Location().Y(), ax.Location().Z()];
        const d = norm([ax.Direction().X(), ax.Direction().Y(), ax.Direction().Z()] as Vec3);
        const [lo, hi] = bboxOf(fc as any), c = mid(lo, hi);
        const at = add(o, scale(d, dot(sub(c, o), d)));
        return { o: r6(at), d, at, size: Math.max(10, len(sub(hi, lo)) * 1.5) };
      }
      throw new Error("Pick a straight edge, a round face (a hole or a shaft) or an axis");
    }
    throw new Error("Pick a straight edge, a round face (a hole or a shaft) or an axis");
  };
  const point = (r: GeoRef): Vec3 => {
    if (r.kind === "origin") return [0, 0, 0];
    if (r.kind === "construct") {
      const g = other(r.id);
      if (g.kind === "point") return g.p;
      if (g.kind === "axis") return g.at;
      return g.at;
    }
    if (r.kind === "vertex") {
      // the corner nearest where it was: the ends of the body's edges
      const s = body(r);
      let best: Vec3 | null = null, bd = Infinity;
      for (const e of s.edges) for (const q of [e.startPoint.toTuple() as Vec3, e.endPoint.toTuple() as Vec3]) {
        const d = len(sub(q, r.p)); if (d < bd) { bd = d; best = q; }
      }
      const [lo, hi] = bboxOf(s);
      // (corners move when the part is resized: the nearest one within a quarter of the part's size)
      if (!best || bd > Math.max(2, len(sub(hi, lo)) * 0.25)) throw new Error("A corner it was built on was not found (the model changed?)");
      return best;
    }
    if (r.kind === "edge") {
      const e = nearestEdge(body(r), r.p);
      if (!e) throw new Error("An edge it was built on was not found (the model changed?)");
      if (e.geomType === "CIRCLE") { const l = (e as any)._geomAdaptor().Circle().Location(); return [l.X(), l.Y(), l.Z()]; }
      return e.pointAt(0.5).toTuple() as Vec3;
    }
    if (r.kind === "face") {
      const fc = nearestFace(body(r), r.p);
      if (!fc) throw new Error("A face it was built on was not found (the model changed?)");
      if (fc.geomType === "SPHERE") { const l = (fc as any)._geomAdaptor().Sphere().Location(); return [l.X(), l.Y(), l.Z()]; }
      return fc.center.toTuple() as Vec3;
    }
    throw new Error("Pick a corner, an edge (its middle, or a round edge's centre) or a point");
  };
  const planeGeom = (o: Vec3, x: Vec3, n: Vec3, at: Vec3, size = S): ConstructGeom => {
    let nn = norm(n), xx = norm(perp(x, nn));
    if (!(len(xx) > 0.5)) xx = across(nn);
    if (f.flip) { nn = scale(nn, -1); }
    return { kind: "plane", plane: { origin: r6(o), xDir: r6(xx), normal: r6(nn) }, at: r6(project(at, o, nn)), size };
  };
  const axisGeom = (o: Vec3, d: Vec3, at?: Vec3, size = S): ConstructGeom => {
    const dd = norm(d);
    const a = at ?? add(o, scale(dd, dot(sub(centre, o), dd)));
    return { kind: "axis", origin: r6(o), dir: r6(dd), at: r6(add(o, scale(dd, dot(sub(a, o), dd)))), size };
  };

  switch (f.kind) {
    case "offsetPlane": {
      const h = plane(need(0, "a plane or a flat face to start from"));
      const d = E(f.distance), n = norm(h.pl.normal);
      return planeGeom(add(h.pl.origin, scale(n, d)), h.pl.xDir, n, add(h.at, scale(n, d)), h.size ?? S);
    }
    case "anglePlane": {
      const L = line(need(0, "an edge or axis for it to turn round"));
      let d = norm(L.d);
      let n0 = L.n0 ? norm(perp(L.n0, d)) : across(d);
      if (!(len(n0) > 0.5)) n0 = across(d);
      // hinged on a model edge, a positive angle opens it like a lid: the half over the face lifts away from it
      if (L.side && len(L.side) > 0.5 && dot(cross(d, L.side), n0) < 0) d = scale(d, -1);
      const n = rot(n0, d, A(f.angle));
      const at = L.at ?? add(L.o, scale(d, dot(sub(centre, L.o), d)));
      const g = planeGeom(L.o, d, n, at, L.size ? Math.max(L.size, S * 0.6) : S) as Extract<ConstructGeom, { kind: "plane" }>;
      return { ...g, hinge: { o: r6(add(L.o, scale(d, dot(sub(at, L.o), d)))), d: r6(d) } };
    }
    case "midPlane": {
      const a = plane(need(0, "the first plane or flat face")), b = plane(need(1, "the second plane or flat face"));
      const n1 = norm(a.pl.normal), n2 = norm(b.pl.normal);
      const size = Math.max(a.size ?? S, b.size ?? S);
      if (Math.abs(dot(n1, n2)) > 0.9999) {
        // parallel: halfway between them
        const o = add(a.pl.origin, scale(n1, dot(sub(b.pl.origin, a.pl.origin), n1) / 2));
        return planeGeom(o, a.pl.xDir, n1, mid(a.at, b.at), size);
      }
      // at an angle: the plane that splits the angle between them (through the line where they meet), with the
      // two picked faces on either side of it
      const u = cross(n1, n2), uu = dot(u, u);
      const d1 = dot(n1, a.pl.origin), d2 = dot(n2, b.pl.origin);
      const p = scale(add(scale(cross(n2, u), d1), scale(cross(u, n1), d2)), 1 / uu);
      const cands = [norm(add(n1, n2)), norm(sub(n1, n2))];
      const split = (c: Vec3) => dot(c, sub(a.at, p)) * dot(c, sub(b.at, p));
      const n = split(cands[0]) < split(cands[1]) ? cands[0] : cands[1];
      return planeGeom(p, norm(u), n, mid(a.at, b.at), size);
    }
    case "pointsPlane": {
      const p1 = point(need(0, "the first point")), p2 = point(need(1, "the second point")), p3 = point(need(2, "the third point"));
      const n = cross(sub(p2, p1), sub(p3, p1));
      if (len(n) < 1e-9 * Math.max(1, len(sub(p2, p1)) ** 2)) throw new Error("The three points are in a line — pick one off to the side");
      const c: Vec3 = [(p1[0] + p2[0] + p3[0]) / 3, (p1[1] + p2[1] + p3[1]) / 3, (p1[2] + p2[2] + p3[2]) / 3];
      const spread = Math.max(len(sub(p2, p1)), len(sub(p3, p1)), len(sub(p3, p2)));
      return planeGeom(p1, sub(p2, p1), n, c, Math.max(15, spread * 1.3));
    }
    case "tangentPlane": {
      const r = need(0, "a round face (a shaft or a hole)");
      if (r.kind !== "face") throw new Error("Pick a round face (a shaft or a hole)");
      const fc = nearestFace(body(r), r.p);
      if (!fc) throw new Error("The face it was built on was not found (the model changed?)");
      if (fc.geomType !== "CYLINDRE") throw new Error("Pick a round face (a shaft or a hole)");
      const cyl = (fc as any)._geomAdaptor().Cylinder(), ax = cyl.Axis();
      const o: Vec3 = [ax.Location().X(), ax.Location().Y(), ax.Location().Z()];
      const d = norm([ax.Direction().X(), ax.Direction().Y(), ax.Direction().Z()] as Vec3);
      // touching the surface where it was tapped, then turned round the axis by the angle
      const along = dot(sub(r.p, o), d), foot = add(o, scale(d, along));
      let r0 = norm(perp(sub(r.p, foot), d));
      if (!(len(r0) > 0.5)) r0 = across(d);
      const radial = rot(r0, d, A(f.angle));
      const at = add(foot, scale(radial, cyl.Radius()));
      const [lo, hi] = bboxOf(fc as any);
      const g = planeGeom(at, d, radial, at, Math.max(10, len(sub(hi, lo)) * 0.9)) as Extract<ConstructGeom, { kind: "plane" }>;
      return { ...g, hinge: { o: r6(foot), d: r6(d) } };
    }
    case "lineAxis": {
      const L = line(need(0, "a straight edge, a round face or an axis"));
      return axisGeom(L.o, L.d, L.at, L.size ? Math.max(L.size, S * 0.5) : S);
    }
    case "pointsAxis": {
      const p1 = point(need(0, "the first point")), p2 = point(need(1, "the second point"));
      const d = sub(p2, p1);
      if (len(d) < 1e-6) throw new Error("The two points are in the same place");
      return axisGeom(p1, d, mid(p1, p2), Math.max(15, len(d) * 1.6));
    }
    case "normalAxis": {
      const r = need(0, "a face or a plane");
      const at = f.refs[1] ? point(f.refs[1]) : null;
      if (r.kind === "face") {
        const fc = nearestFace(body(r), r.p);
        if (!fc) throw new Error("The face it was built on was not found (the model changed?)");
        if (fc.geomType === "PLANE") {
          const n = faceNormal(fc, fc.center.toTuple() as Vec3), q = at ? project(at, r.p, n) : r.p;
          return axisGeom(q, n, q, S * 0.6);
        }
        // a curved face: square to the surface where it was tapped
        const q = at ?? r.p, n = faceNormal(fc, q);
        return axisGeom(q, n, q, S * 0.6);
      }
      const h = plane(r), n = norm(h.pl.normal), q = at ? project(at, h.pl.origin, n) : h.at;
      return axisGeom(q, n, q, S * 0.6);
    }
    case "planesAxis": {
      const a = plane(need(0, "the first plane or flat face")), b = plane(need(1, "the second plane or flat face"));
      const n1 = norm(a.pl.normal), n2 = norm(b.pl.normal), u = cross(n1, n2), uu = dot(u, u);
      if (uu < 1e-8) throw new Error("Those two planes are parallel, so they never meet");
      const d1 = dot(n1, a.pl.origin), d2 = dot(n2, b.pl.origin);
      const p = scale(add(scale(cross(n2, u), d1), scale(cross(u, n1), d2)), 1 / uu);
      return axisGeom(p, u, undefined, Math.max(a.size ?? S, b.size ?? S));
    }
    case "point":
      return { kind: "point", p: r6(point(need(0, "a corner, an edge or a point"))) };
    case "midPoint": {
      const p1 = point(need(0, "the first point")), p2 = point(need(1, "the second point"));
      return { kind: "point", p: r6(mid(p1, p2)) };
    }
  }
}

/** a plane field's value (an origin plane's name or a construction plane's id) as a plane */
export function namedOrConstructPlane(name: string, cons: Cons): { origin: Vec3; normal: Vec3; xDir: Vec3 } {
  if (name === "XY" || name === "XZ" || name === "YZ") {
    const n: Vec3 = name === "XY" ? [0, 0, 1] : name === "XZ" ? [0, 1, 0] : [1, 0, 0];
    return { origin: [0, 0, 0], normal: n, xDir: name === "YZ" ? [0, 1, 0] : [1, 0, 0] };
  }
  const g = cons.get(name);
  if (!g) throw new Error("Its construction plane is gone (or comes later in the timeline)");
  if (g.kind !== "plane") throw new Error("That's not a construction plane");
  return { origin: g.plane.origin, normal: norm(g.plane.normal), xDir: g.plane.xDir };
}
/** an axis field's value (X / Y / Z or a construction axis's id) as a line */
export function namedOrConstructAxis(name: string, cons: Cons): { origin: Vec3 | null; dir: Vec3 } {
  if (name === "X") return { origin: null, dir: [1, 0, 0] };
  if (name === "Y") return { origin: null, dir: [0, 1, 0] };
  if (name === "Z") return { origin: null, dir: [0, 0, 1] };
  const g = cons.get(name);
  if (!g) throw new Error("Its construction axis is gone (or comes later in the timeline)");
  if (g.kind !== "axis") throw new Error("That's not a construction axis");
  return { origin: g.origin, dir: norm(g.dir) };
}
/** a construction point's position (Move's pivot, a circular pattern's centre) */
export function constructPoint(id: string, cons: Cons): Vec3 {
  const g = cons.get(id);
  if (!g) throw new Error("Its construction point is gone (or comes later in the timeline)");
  if (g.kind !== "point") throw new Error("That's not a construction point");
  return g.p;
}
