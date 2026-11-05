// Drag handles: where the arrows go for the feature being edited, which way they point, and how fast the
// geometry under them moves as the value changes. Computed in the worker because it needs the model as it was
// before the feature (edges for fillets, faces for push/pull) and the same placement maths the features use.
import * as R from "replicad";
import { evaluate, type EvalCtx } from "../core/expr";
import { findRegions, regionsForSeeds } from "../core/regions";
import type { ConstructGeom, Feature, PlaneDef, SketchFeature, Vec3 } from "../core/types";
import { isConstructId } from "../core/types";
import { namedOrConstructAxis, namedOrConstructPlane } from "./construct";
import { add, cross, dot, norm, scale, sub, toLocal, toWorld } from "../core/vec";
import { anyPerp, bboxOf, cylinderIsInternal, faceNormal, nearestEdge, nearestFace, type BodyState } from "./engine";

export interface HandleGeom {
  /** the field the drag edits — and the one the panel focuses when the drag ends */
  key: string;
  /** current value, in mm (lengths) or degrees (angles) */
  value: number;
  unit: "len" | "angle";
  /** where the arrow's tail sits (on the surface or point that moves) */
  at: Vec3;
  /** the way the arrow points (unit) */
  axis: Vec3;
  /** how far `at` moves along `axis` per +1 of value (may be negative: the value shrinks as you pull outwards) */
  rate: number;
  min?: number;
  max?: number;
  /** values of 0 are refused by the feature (the drag skips over zero) */
  nonZero?: boolean;
  /** handles sharing a group are alternatives for the same value; the one whose `facing` looks at the camera is shown */
  group?: string;
  facing?: Vec3;
  /** dragging this face also moves the part (a vec3 field, plane-local, per +1 of value) so the opposite face stays put */
  shift?: { key: string; vec: Vec3 };
  /** a turning handle: `at` swings round `axis` through `center`; value is the angle in degrees */
  turn?: { center: Vec3; axis: Vec3 };
  color?: string;
  /** screen pixels between `at` and the arrow's tail (spreads out arrows that share a starting point) */
  gap?: number;
  /** shown before the value in its tag ("Ø" for a diameter) */
  prefix?: string;
}

/** one arrow of the position control: moves the thing along `dir` as its field changes */
export interface GizmoAxis { key: string; label: "X" | "Y" | "Z"; dir: Vec3; value: number }
/**
 * The position control for whatever the open tool places: a dot at the thing's middle with a close cluster of
 * X / Y / Z arrows (each a field, in mm), the dot itself dragging freely in the plane of two of them, and (when the
 * thing can turn) a rotation about `rotate.axis` (degrees).
 */
export interface GizmoGeom {
  center: Vec3;
  axes: GizmoAxis[];
  /** dragging the dot moves along these two axes (indexes into `axes`) */
  free?: [number, number];
  rotate?: { key: string; axis: Vec3; value: number; /** a field choosing the axis (Move): X / Y / Z */ axisKey?: string; axisValue?: string };
  /** moving is what the tool is for (Move): the arrows are always out. Otherwise they wait behind the dot. */
  primary?: boolean;
  /** only turning (an angled construction plane): the curved arrow is out from the start, and there's no dot */
  turnOnly?: boolean;
}

type Shape = R.Shape3D;
type State = Map<string, BodyState>;
export interface HandleInput {
  f: Feature;
  before: State;
  after: State;
  sketches: Map<string, SketchFeature>;
  ctx: EvalCtx;
  /** local (pre-placement) bounding boxes of generated shapes, by feature id */
  localBox: Map<string, [Vec3, Vec3]>;
  /** construction geometry, as worked out in this evaluation */
  constructs: Map<string, ConstructGeom>;
}

const X: Vec3 = [1, 0, 0], Y: Vec3 = [0, 1, 0], Z: Vec3 = [0, 0, 1];
const neg = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];
const len3 = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
/** rotate v about unit axis a by deg */
export function rotateAbout(v: Vec3, a: Vec3, deg: number): Vec3 {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  const d = dot(a, v), cr = cross(a, v);
  return [v[0] * c + cr[0] * s + a[0] * d * (1 - c), v[1] * c + cr[1] * s + a[1] * d * (1 - c), v[2] * c + cr[2] * s + a[2] * d * (1 - c)];
}

/** frame of a placed, rotated, offset local shape (primitives and generators) */
function placement(pl: PlaneDef, rotDeg: number, off: Vec3) {
  const x = norm(pl.xDir), n = norm(pl.normal), y = norm(cross(n, x));
  const rz = (p: Vec3): Vec3 => { const t = (rotDeg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t); return [p[0] * c - p[1] * s, p[0] * s + p[1] * c, p[2]]; };
  const toW = (q: Vec3): Vec3 => add(pl.origin, add(add(scale(x, q[0]), scale(y, q[1])), scale(n, q[2])));
  return {
    rz,
    /** local point → world */
    pt: (p: Vec3) => toW(add(rz(p), off)),
    /** local direction → world */
    dir: (d: Vec3): Vec3 => sub(toW(rz(d)), pl.origin),
  };
}

function unionBox(state: State, ids: string[]): [Vec3, Vec3] | null {
  let out: [Vec3, Vec3] | null = null;
  for (const id of ids) {
    const b = state.get(id); if (!b) continue;
    const bb = bboxOf(b.shape);
    out = out ? [[Math.min(out[0][0], bb[0][0]), Math.min(out[0][1], bb[0][1]), Math.min(out[0][2], bb[0][2])], [Math.max(out[1][0], bb[1][0]), Math.max(out[1][1], bb[1][1]), Math.max(out[1][2], bb[1][2])]] : bb;
  }
  return out;
}
const mid = (b: [Vec3, Vec3]): Vec3 => scale(add(b[0], b[1]), 0.5);

/** the in-face direction perpendicular to an edge at `p`, pointing into the face */
function intoFace(face: R.Face, p: Vec3, t: Vec3, eps: number): Vec3 | null {
  let n: Vec3;
  try { n = faceNormal(face, p); } catch { return null; }
  const u = norm(cross(n, t));
  if (!(len3(u) > 0.5)) return null;
  const d = (q: Vec3) => { try { return R.measureDistanceBetween(R.makeVertex(q), face); } catch { return Infinity; } };
  const a = d(add(p, scale(u, eps))), b = d(add(p, scale(u, -eps)));
  if (Math.min(a, b) > eps * 0.35) return null;
  return a <= b ? u : neg(u);
}

/** where an edge reference sits on its edge, the edge direction there and the two faces' in-face directions */
function edgeFrame(shape: Shape, p: Vec3): { m: Vec3; u1: Vec3; u2: Vec3 } | null {
  const e = nearestEdge(shape, p); if (!e) return null;
  let best = 0.5, bd = Infinity;
  for (let i = 0; i <= 40; i++) {
    const q = e.pointAt(i / 40).toTuple() as Vec3;
    const d = len3(sub(q, p)); if (d < bd) { bd = d; best = i / 40; }
  }
  const m = e.pointAt(best).toTuple() as Vec3;
  const t = norm(e.tangentAt(Math.min(0.999, Math.max(0.001, best))).toTuple() as Vec3);
  const bb = bboxOf(shape);
  const eps = Math.max(0.02, len3(sub(bb[1], bb[0])) * 0.002);
  const faces: R.Face[] = [];
  const v = R.makeVertex(m);
  for (const f of shape.faces) {
    let d: number; try { d = R.measureDistanceBetween(v, f); } catch { continue; }
    if (d < eps * 0.05) faces.push(f);
  }
  const us = faces.map((f) => intoFace(f, m, t, eps)).filter(Boolean) as Vec3[];
  if (us.length < 2) return null;
  return { m, u1: us[0], u2: us[1] };
}

/** where the position control goes for the open tool, if it places or moves something */
export function featureGizmo(inp: HandleInput): GizmoGeom | null {
  const { f, before, ctx, localBox } = inp;
  const E = (x: string) => evaluate(x || "0", ctx);
  const A = (x: string) => evaluate(x || "0", { ...ctx, angle: true });
  const ff = f as any;
  const axesOf = (pl: PlaneDef) => { const x = norm(pl.xDir), n = norm(pl.normal); return { x, y: norm(cross(n, x)), n }; };
  switch (f.type) {
    case "primitive": case "gear": case "hinge": case "snapfit": case "text": case "library": {
      if (f.type === "text" && f.wrap) {
        // wrapped round a cylinder: X moves it round (along the surface), Y along the axis; no turning
        const off = f.offset.map(E), W = wrapFrame(f.wrap, off[0]);
        return { center: W.pt(off[1], f.wrap.radius), axes: [{ key: "offset.0", label: "X", dir: W.t, value: off[0] }, { key: "offset.1", label: "Y", dir: W.z, value: off[1] }], free: [0, 1] };
      }
      const pl: PlaneDef = ff.plane; if (!pl) return null;
      const off = (ff.offset as string[]).map(E);
      const off3: Vec3 = [off[0] ?? 0, off[1] ?? 0, off[2] ?? 0];
      const P = placement(pl, A(ff.rotate), off3);
      const { x, y, n } = axesOf(pl);
      const lb = localBox.get(f.id);
      let center = P.pt(lb ? mid(lb) : [0, 0, 0]);
      if (f.type === "text") {
        const size = E(ff.size), lines = Math.max(1, String(ff.text).replace(/\r/g, "").split("\n").length);
        center = P.pt([0, (size * (1 + 1.45 * (lines - 1))) / 2, 0]);
      }
      const axes: GizmoAxis[] = [{ key: "offset.0", label: "X", dir: x, value: off3[0] }, { key: "offset.1", label: "Y", dir: y, value: off3[1] }];
      if ((ff.offset as string[]).length > 2) axes.push({ key: "offset.2", label: "Z", dir: n, value: off3[2] });
      return { center, axes, free: [0, 1], rotate: { key: "rotate", axis: n, value: A(ff.rotate) } };
    }
    case "move": {
      const bx0 = unionBox(before, f.bodies); if (!bx0) return null;
      const t = f.translate.map(E) as Vec3;
      const ang = A(f.angle);
      const ma = namedOrConstructAxis(f.axis, inp.constructs);
      const piv = ma.origin ?? (f.pivotPoint && inp.constructs.get(f.pivotPoint)?.kind === "point" ? (inp.constructs.get(f.pivotPoint) as { p: Vec3 }).p : (f.pivot.map(E) as Vec3));
      const ax: Vec3 = ma.dir;
      const C0 = mid(bx0);
      const c = add(piv, scale(ax, dot(sub(C0, piv), ax)));
      const C = add(add(c, rotateAbout(sub(C0, c), ax, ang)), t);
      return {
        center: C,
        axes: [{ key: "translate.0", label: "X", dir: X, value: t[0] }, { key: "translate.1", label: "Y", dir: Y, value: t[1] }, { key: "translate.2", label: "Z", dir: Z, value: t[2] }],
        free: [0, 1],
        // (round a construction axis there's no X / Y / Z to choose between)
        rotate: { key: "angle", axis: ax, value: ang, ...(isConstructId(f.axis) ? {} : { axisKey: "axis", axisValue: f.axis }) },
        primary: true,
      };
    }
    case "construct": {
      // Plane at Angle / Tangent Plane: turned round their hinge with the curved arrow, as rotations are
      const g = inp.constructs.get(f.id);
      if (!g || g.kind !== "plane" || !g.hinge || (f.kind !== "anglePlane" && f.kind !== "tangentPlane")) return null;
      return { center: g.hinge.o, axes: [], rotate: { key: "angle", axis: g.hinge.d, value: A(f.angle ?? "0") }, primary: true, turnOnly: true };
    }
    case "hole": {
      if (!f.plane || !f.points.length) return null;
      const i = f.points.length - 1;
      const { x, y } = axesOf(f.plane);
      const px = E(f.points[i][0]), py = E(f.points[i][1]);
      return { center: toWorld(f.plane, px, py), axes: [{ key: `points.${i}.0`, label: "X", dir: x, value: px }, { key: `points.${i}.1`, label: "Y", dir: y, value: py }], free: [0, 1] };
    }
  }
  return null;
}

export function featureHandles(inp: HandleInput): HandleGeom[] {
  const { f, before, after, sketches, ctx, localBox } = inp;
  const E = (x: string) => evaluate(x, ctx);
  const A = (x: string) => evaluate(x, { ...ctx, angle: true });
  const out: HandleGeom[] = [];
  const lin = (key: string, value: number, at: Vec3, axis: Vec3, rate: number, o: Partial<HandleGeom> = {}) => {
    if (!isFinite(value) || !at.every(isFinite) || !(len3(axis) > 0.5)) return;
    out.push({ key, value, unit: "len", at, axis: norm(axis), rate, ...o });
  };
  const ff = f as any;
  switch (f.type) {
    case "extrude": {
      const sk = sketches.get(f.profile.sketch); if (!sk) break;
      const regs = regionsForSeeds(findRegions(sk), f.profile.seeds);
      if (!regs.length) break;
      const r = regs.reduce((a, b) => (Math.abs(b.area) > Math.abs(a.area) ? b : a));
      const c = toWorld(sk.plane, r.seed[0], r.seed[1]);
      const n = norm(sk.plane.normal);
      const D = E(f.distance);
      if (f.mode === "symmetric") {
        const s = Math.sign(D) || 1;
        lin("distance", D, add(c, scale(n, Math.abs(D) / 2)), n, 0.5 * s, { group: "distance", facing: n, nonZero: true });
        lin("distance", D, add(c, scale(n, -Math.abs(D) / 2)), neg(n), 0.5 * s, { group: "distance", facing: neg(n), nonZero: true });
      } else {
        const fl = f.flip ? -1 : 1, d1 = fl * D;
        const s = Math.sign(d1) || fl;
        lin("distance", D, add(c, scale(n, d1)), scale(n, s), s * fl, { nonZero: true });
        if (f.mode === "two") {
          const d2 = E(f.distance2);
          lin("distance2", d2, add(c, scale(n, -Math.abs(d2))), neg(n), Math.sign(d2) || 1, { min: 0 });
        }
      }
      break;
    }
    case "revolve": {
      const sk = sketches.get(f.profile.sketch); if (!sk) break;
      const regs = regionsForSeeds(findRegions(sk), f.profile.seeds);
      if (!regs.length) break;
      const r = regs.reduce((a, b) => (Math.abs(b.area) > Math.abs(a.area) ? b : a));
      let o2: [number, number] = [0, 0], d2: [number, number] = [1, 0];
      if (isConstructId(f.axis)) {
        const g = inp.constructs.get(f.axis); if (g?.kind !== "axis") break;
        const a = toLocal(sk.plane, g.origin), b = toLocal(sk.plane, add(g.origin, g.dir));
        o2 = [a[0], a[1]]; d2 = [b[0] - a[0], b[1] - a[1]];
      } else if (f.axis === "Y") d2 = [0, 1];
      else if (f.axis !== "X") {
        const ln = sk.entities.find((e) => e.id === f.axis);
        if (!ln || ln.kind !== "line") break;
        const p1 = sk.points.find((p) => p.id === ln.p1)!, p2 = sk.points.find((p) => p.id === ln.p2)!;
        o2 = [p1.x, p1.y]; d2 = [p2.x - p1.x, p2.y - p1.y];
      }
      const origin = toWorld(sk.plane, o2[0], o2[1]);
      const ax = norm(sub(toWorld(sk.plane, o2[0] + d2[0], o2[1] + d2[1]), origin));
      const s = toWorld(sk.plane, r.seed[0], r.seed[1]);
      const center = add(origin, scale(ax, dot(sub(s, origin), ax)));
      const r0 = sub(s, center);
      if (len3(r0) < 1e-6) break;
      const ang = A(f.angle);
      const at = add(center, rotateAbout(r0, ax, ang));
      const tangent = norm(cross(ax, sub(at, center)));
      out.push({ key: "angle", value: ang, unit: "angle", at, axis: (ang < 0 ? neg(tangent) : tangent), rate: 1, min: -360, max: 360, nonZero: true, turn: { center, axis: ax } });
      break;
    }
    case "primitive": {
      const p = (k: string) => E(f.params[k] ?? "0");
      const off = f.offset.map((x) => E(x || "0")) as Vec3;
      const P = placement(f.plane, A(f.rotate || "0"), off);
      const z0 = (h: number) => (f.centered ? -h / 2 : 0);
      const hr = f.centered ? 0.5 : 1;
      /** a face handle in local coordinates; `rO` = how fast the opposite face moves outwards */
      const face = (key: string, value: number, lp: Vec3, ln: Vec3, rF: number, rO: number, group = key) => {
        const axis = P.dir(ln);
        if (rF < 0.25) lin(key, value, P.pt(lp), axis, rF + rO, { group, facing: axis, shift: { key: "offset", vec: scale(P.rz(ln), rO) } });
        else lin(key, value, P.pt(lp), axis, rF, { group, facing: axis });
      };
      const radial = (key: string, value: number, r: number, z: number, rate: number, inward = false) => {
        for (const d of [X, Y, neg(X), neg(Y)] as Vec3[]) {
          const axis = P.dir(d);
          lin(key, value, P.pt(add(scale(d, r), [0, 0, z])), axis, rate, { group: key, facing: inward ? neg(axis) : axis, min: 0.01, prefix: "Ø" });
        }
      };
      const height = (h: number, topExtra = 0) => {
        face("params.height", h, [0, 0, z0(h) + h + topExtra], Z, hr, f.centered ? 0.5 : 0);
        face("params.height", h, [0, 0, z0(h)], neg(Z), f.centered ? 0.5 : 0, hr);
      };
      switch (f.shape) {
        case "box": case "wedge": {
          const lb = localBox.get(f.id);
          if (!lb) break;
          const c = mid(lb), wedge = f.shape === "wedge";
          const sz = sub(lb[1], lb[0]);
          const dims: [string, number, number][] = [["params.width", p("width"), 0], ["params.depth", p("depth"), 1], ["params.height", p("height"), 2]];
          for (const [key, V, i] of dims) {
            if (!(V > 0)) continue;
            const e: Vec3 = [0, 0, 0]; e[i] = 1;
            const rB = lb[1][i] / V, rA = -lb[0][i] / V;
            const pB = [...c] as Vec3; pB[i] = lb[1][i];
            const pA = [...c] as Vec3; pA[i] = lb[0][i];
            if (wedge) {
              // the wedge's tall side is at −X and it slopes down to a sharp toe at +X: keep arrows on real faces
              if (i === 0) { pB[2] = lb[0][2]; pA[2] = lb[0][2] + sz[2] * 0.5; }
              if (i === 1) { pB[0] = pA[0] = lb[0][0] + sz[0] * 0.25; pB[2] = pA[2] = lb[0][2] + sz[2] * 0.35; }
              if (i === 2) { pB[0] = lb[0][0]; pA[0] = lb[0][0] + sz[0] * 0.25; }
            }
            face(key, V, pB, e, rB, rA);
            face(key, V, pA, neg(e), rA, rB);
          }
          break;
        }
        case "cylinder": case "prism": {
          const h = p("height"), r = p("diameter") / 2;
          radial("params.diameter", p("diameter"), r, z0(h) + h / 2, 0.5);
          height(h);
          break;
        }
        case "tube": {
          const h = p("height");
          radial("params.diameter", p("diameter"), p("diameter") / 2, z0(h) + h / 2, 0.5);
          radial("params.inner", p("inner"), p("inner") / 2, z0(h) + h, 0.5, true);
          height(h);
          break;
        }
        case "sphere": {
          const d = p("diameter"), r = d / 2, zc = z0(d) + r;
          lin("params.diameter", d, P.pt([0, 0, zc + r]), P.dir(Z), hr, { group: "params.diameter", facing: P.dir(Z), min: 0.01, prefix: "Ø" });
          for (const e of [X, Y, neg(X), neg(Y)] as Vec3[]) lin("params.diameter", d, P.pt(add(scale(e, r), [0, 0, zc])), P.dir(e), 0.5, { group: "params.diameter", facing: P.dir(e), min: 0.01, prefix: "Ø" });
          break;
        }
        case "cone": {
          const h = p("height");
          radial("params.diameter", p("diameter"), p("diameter") / 2, z0(h), 0.5);
          radial("params.top", p("top"), p("top") / 2, z0(h) + h, 0.5);
          height(h);
          break;
        }
        case "torus": {
          const R0 = p("diameter") / 2, t = p("tube"), zc = z0(t) + t / 2;
          radial("params.diameter", p("diameter"), R0 + t / 2, zc, 0.5);
          for (const e of [X, Y, neg(X), neg(Y)] as Vec3[]) lin("params.tube", t, P.pt(add(scale(e, R0), [0, 0, zc + t / 2])), P.dir(Z), hr, { group: "params.tube", facing: norm(add(P.dir(e), scale(P.dir(Z), 0.6))), min: 0.01, prefix: "Ø" });
          break;
        }
      }
      break;
    }
    case "fillet": case "chamfer": {
      // the arrow sits on the last edge picked; for a face or a whole body, on its longest straight edge
      let ref: { body: string; p: Vec3 } | undefined = f.edges[f.edges.length - 1];
      if (!ref) {
        const fr0 = f.faces?.[0], bid = fr0?.body ?? f.bodies?.[0], b0 = bid ? before.get(bid) : undefined;
        const face = fr0 && b0 ? nearestFace(b0.shape, fr0.p) : null;
        const list = face ? face.edges : b0 ? b0.shape.edges.slice(0, 200) : [];
        let best: R.Edge | null = null, bl = 0;
        for (const e of list) { if (e.geomType !== "LINE") continue; let l = 0; try { l = R.measureLength(e); } catch { /* */ } if (l > bl) { bl = l; best = e; } }
        if (best && bid) ref = { body: bid, p: best.pointAt(0.5).toTuple() as Vec3 };
      }
      if (!ref) break;
      const b = before.get(ref.body); if (!b) break;
      const fr = edgeFrame(b.shape, ref.p); if (!fr) break;
      const alpha = Math.acos(Math.max(-1, Math.min(1, dot(fr.u1, fr.u2))));
      if (!(alpha > 0.05 && alpha < Math.PI - 0.05)) break;
      const bis = norm(add(fr.u1, fr.u2));
      const rate = f.type === "fillet" ? 1 / Math.sin(alpha / 2) - 1 : Math.cos(alpha / 2);
      const v = E(f.type === "fillet" ? f.radius : f.distance);
      // the arrow rides on the new rounded/bevelled surface, pointing in along the corner's bisector
      lin(f.type === "fillet" ? "radius" : "distance", v, add(fr.m, scale(bis, rate * v)), bis, rate, { min: 0.01 });
      break;
    }
    case "shell": {
      const ref = f.faces[0]; const b = before.get(f.body); if (!ref || !b) break;
      const face = nearestFace(b.shape, ref.p); if (!face) break;
      let best: R.Edge | null = null, bl = 0;
      for (const e of face.edges) { let l = 0; try { l = R.measureLength(e); } catch { /* */ } if (l > bl) { bl = l; best = e; } }
      if (!best) break;
      const m = best.pointAt(0.5).toTuple() as Vec3, t = norm(best.tangentAt(0.5).toTuple() as Vec3);
      const bb = bboxOf(b.shape);
      const u = intoFace(face, m, t, Math.max(0.02, len3(sub(bb[1], bb[0])) * 0.002)); if (!u) break;
      const th = E(f.thickness);
      // on the rim of the opening: the wall grows inwards from the outside
      lin("thickness", th, add(m, scale(u, th)), u, 1, { min: 0.01 });
      break;
    }
    case "hole": {
      if (!f.plane || !f.points.length) break;
      const pl = f.plane, n = norm(pl.normal), xd = norm(pl.xDir), yd = norm(cross(n, xd));
      // on the hole you're working on (the last one placed — where the move dot is too); its sizes go for them all
      const last = f.points[f.points.length - 1];
      const T = toWorld(pl, E(last[0]), E(last[1]));
      const d = E(f.diameter);
      // just the two main sizes on the model — the hole's Ø and how deep it goes; a counterbore's or countersink's
      // head, a nut pocket and the rest are in the picture in Parameters (a crowd of arrows on a small hole is
      // hard to read and harder to hit)
      const diag = [norm(add(xd, yd)), norm(sub(yd, xd)), norm(neg(add(xd, yd))), norm(sub(xd, yd))];
      // (a hair above the face: exactly on it, the arrow can't tell the open side from the material, and ends up
      // squeezed inside a small hole)
      const up = 0.02;
      if (!f.tapped) for (const e of diag) lin("diameter", d, add(add(T, scale(e, d / 2)), scale(n, up)), e, 0.5, { group: "diameter", facing: neg(e), min: 0.01, prefix: "Ø" });
      if (!f.through) lin("depth", E(f.depth), sub(T, scale(n, E(f.depth))), neg(n), 1, { min: 0.01 });
      break;
    }
    case "thread": case "knurl": {
      if (!ff.face) break;
      const b = before.get(ff.face.body); if (!b) break;
      const face = nearestFace(b.shape, ff.face.p);
      if (!face || face.geomType !== "CYLINDRE") break;
      const cyl = (face as any)._geomAdaptor().Cylinder();
      const ax = cyl.Axis();
      const loc: Vec3 = [ax.Location().X(), ax.Location().Y(), ax.Location().Z()];
      const dir: Vec3 = norm([ax.Direction().X(), ax.Direction().Y(), ax.Direction().Z()]);
      const radius = cyl.Radius();
      const uv = (face as any).UVBounds;
      const zmin = uv.vMin as number, zmax = uv.vMax as number, full = zmax - zmin;
      if (!(full > 0)) break;
      const internal = f.type === "thread" && cylinderIsInternal(face);
      const e1 = anyPerp(dir), e2 = norm(cross(dir, e1));
      const around = (key: string, value: number, z: number, axis: Vec3, rate: number, r = radius, o: Partial<HandleGeom> = {}) => {
        for (const e of [e1, e2, neg(e1), neg(e2)]) {
          lin(key, value, add(add(loc, scale(dir, z)), scale(e, r)), axis, rate, { group: key, facing: internal ? neg(e) : e, ...o });
        }
      };
      if (!ff.full) {
        const off = Math.max(0, E(ff.offset || "0"));
        const L = Math.min(full - off, E(ff.length));
        around("length", E(ff.length), zmax - off - L, neg(dir), 1, radius, { min: 0.5 });
        around("offset", off, zmax - off, neg(dir), 1, radius, { min: 0 });
      }
      if (f.type === "knurl") {
        const depth = E(ff.depth), zm = ff.full ? (zmin + zmax) / 2 : zmax - Math.max(0, E(ff.offset || "0")) - E(ff.length) / 2;
        for (const e of [e1, e2, neg(e1), neg(e2)]) lin("depth", depth, add(add(loc, scale(dir, zm)), scale(e, radius - depth)), neg(e), 1, { group: "depth", facing: e, min: 0.05 });
      }
      break;
    }
    case "move": break; // moved and turned with the position control (featureGizmo)
    case "pattern": {
      if (f.kind !== "linear") break;
      const bx0 = unionBox(before, f.bodies); if (!bx0) break;
      const C0 = mid(bx0);
      const ax = (k: string): Vec3 => { try { return namedOrConstructAxis(k, inp.constructs).dir; } catch { return Z; } };
      const n1 = Math.max(1, Math.round(evaluate(f.count, { ...ctx, angle: true }))), sp = E(f.spacing || "0");
      if (n1 > 1) { const s = Math.sign(sp) || 1; lin("spacing", sp, add(C0, scale(ax(f.dir), sp * (n1 - 1))), scale(ax(f.dir), s), s * (n1 - 1)); }
      if (f.dir2 !== "none") {
        const n2 = Math.max(1, Math.round(evaluate(f.count2, { ...ctx, angle: true }))), sp2 = E(f.spacing2 || "0");
        if (n2 > 1) { const s = Math.sign(sp2) || 1; lin("spacing2", sp2, add(C0, scale(ax(f.dir2), sp2 * (n2 - 1))), scale(ax(f.dir2), s), s * (n2 - 1)); }
      }
      break;
    }
    case "mirror": case "split": {
      const ids = f.type === "mirror" ? f.bodies : [f.body];
      const bx0 = unionBox(before, ids); if (!bx0) break;
      let mp: { origin: Vec3; normal: Vec3 };
      try { mp = namedOrConstructPlane(f.plane, inp.constructs); } catch { break; }
      const nv = mp.normal;
      const off = E(f.offset || "0");
      const C0 = mid(bx0);
      lin("offset", off, add(sub(C0, scale(nv, dot(sub(C0, mp.origin), nv))), scale(nv, off)), nv, 1);
      break;
    }
    case "construct": {
      const g = inp.constructs.get(f.id);
      if (!g || g.kind !== "plane") break;
      const n = norm(g.plane.normal);
      if (f.kind === "offsetPlane") {
        // the distance runs along the plane it started from (before any flip)
        const base = f.flip ? neg(n) : n;
        const d = E(f.distance || "0");
        lin("distance", d, g.at, scale(base, Math.sign(d) || 1), Math.sign(d) || 1);
      } // (an angle is turned with the position control's curved arrow: featureGizmo)
      break;
    }
    case "text": {
      if (f.layout !== 2) break;
      if (f.wrap) {
        const size = E(f.size), depth = Math.abs(E(f.depth));
        const lines = Math.max(1, f.text.replace(/\r/g, "").split("\n").length), k = 1 + 1.45 * (lines - 1);
        const off = f.offset.map((x) => E(x || "0")), W = wrapFrame(f.wrap, off[0]), R0 = f.wrap.radius;
        lin("size", size, W.pt(off[1] + (size * k) / 2, R0), W.z, k / 2, { min: 0.1 });
        // engraving goes into the material: in from the outside, out into the wall of a bore
        const into = (f.op === "cut") !== !!f.wrap.inside ? -1 : 1;
        lin("depth", depth, W.pt(off[1], R0 + into * depth), scale(W.r, into), 1, { min: 0.05 });
        break;
      }
      const size = E(f.size), depth = Math.abs(E(f.depth));
      const lines = Math.max(1, f.text.replace(/\r/g, "").split("\n").length);
      const off = f.offset.map((x) => E(x || "0"));
      const P = placement(f.plane, A(f.rotate || "0"), [off[0], off[1], 0]);
      const k = 1 + 1.45 * (lines - 1);
      lin("size", size, P.pt([0, (size * k) / 2, 0]), P.dir(Y), k / 2, { min: 0.1 });
      const cut = f.op === "cut";
      lin("depth", depth, P.pt([0, 0, cut ? -depth : depth]), P.dir(cut ? neg(Z) : Z), 1, { min: 0.05 });
      break;
    }
    case "pressPull": {
      const ref = f.faces[0]; if (!ref) break;
      const b = before.get(ref.body); if (!b) break;
      const face = nearestFace(b.shape, ref.p); if (!face || face.geomType !== "PLANE") break;
      const c = face.center.toTuple() as Vec3, n = faceNormal(face, c);
      const d = E(f.distance), s = Math.sign(d) || 1;
      lin("distance", d, add(c, scale(n, d)), scale(n, s), s, { nonZero: true });
      break;
    }
    case "gear": case "hinge": case "snapfit": {
      const lb = localBox.get(f.id); if (!lb) break;
      const off = ff.offset.map((x: string) => E(x || "0")) as Vec3;
      const P = placement(ff.plane, A(ff.rotate || "0"), off);
      const face = (key: string, value: number, lp: Vec3, ln: Vec3, rF: number, rO: number, group = key) => {
        const axis = P.dir(ln);
        if (rF < 0.25) lin(key, value, P.pt(lp), axis, rF + rO, { group, facing: axis, shift: { key: "offset", vec: scale(P.rz(ln), rO) }, min: 0.01 });
        else lin(key, value, P.pt(lp), axis, rF, { group, facing: axis, min: 0.01 });
      };
      if (f.type === "gear") {
        const t = E(ff.thickness), bore = E(ff.bore || "0"), ra = lb[1][0];
        const rx = bore / 2 + (ra - bore / 2) * 0.45;
        face("thickness", t, [rx, 0, lb[1][2]], Z, 1, 0);
        face("thickness", t, [rx, 0, lb[0][2]], neg(Z), 0, 1);
        for (const e of [X, Y, neg(X), neg(Y)] as Vec3[]) lin("bore", bore, P.pt(add(scale(e, bore / 2), [0, 0, lb[1][2]])), P.dir(e), 0.5, { group: "bore", facing: P.dir(neg(e)), min: 0, prefix: "Ø" });
      } else if (f.type === "hinge") {
        const L = E(ff.length), W = E(ff.width), t = E(ff.thickness), D = E(ff.diameter);
        face("length", L, [L, -W * 0.6, t / 2], X, 1, 0);
        face("length", L, [0, -W * 0.6, t / 2], neg(X), 0, 1);
        face("width", W, [L / 2, W, t / 2], Y, 1, 1);
        face("width", W, [L / 2, -W, t / 2], neg(Y), 1, 1);
        face("thickness", t, [L * 0.5, -W * 0.75, t], Z, 1, 0);
        const n = Math.max(3, Math.round(evaluate(ff.knuckles, { ...ctx, angle: true })) | 1);
        const seg = (L - (n - 1) * evaluate(ff.clearance, { ...ctx, units: "mm" })) / n;
        face("diameter", D, [seg / 2, 0, D], Z, 1, 0);
      } else {
        const L = E(ff.length), t = E(ff.thickness), w = E(ff.width), y = E(ff.overhang);
        face("length", L, [t / 2, 0, lb[1][2]], Z, 1, 0);
        face("thickness", t, [t, 0, L * 0.4], X, 1, 0);
        face("width", w, [t / 2, w / 2, L * 0.4], Y, 0.5, 0.5);
        face("width", w, [t / 2, -w / 2, L * 0.4], neg(Y), 0.5, 0.5);
        const ret = A(ff.retention || "90"), dRet = ret >= 89.99 ? 0 : y / Math.tan((Math.max(30, ret) * Math.PI) / 180);
        face("overhang", y, [t + y, 0, L + dRet + Math.max(0.3, y * 0.25) / 2], X, 1, 0);
      }
      break;
    }
  }
  return out;
}

/** where wrapped text sits on its cylinder: the point `along` the axis at radius `r`, `round` (a distance measured
 * on the surface) from its reference direction, with the directions round (t), outwards (r) and along (z) there */
function wrapFrame(w: { origin: Vec3; axis: Vec3; radius: number; ref: Vec3; inside?: boolean }, round: number) {
  const z = norm(w.axis), x = norm(sub(w.ref, scale(z, dot(w.ref, z)))), y = cross(z, x);
  const th = ((w.inside ? -1 : 1) * round) / w.radius;
  const r = add(scale(x, Math.cos(th)), scale(y, Math.sin(th)));
  const t = scale(add(scale(x, -Math.sin(th)), scale(y, Math.cos(th))), w.inside ? -1 : 1);
  return { r, t, z, pt: (along: number, rad: number) => add(add(w.origin, scale(r, rad)), scale(z, along)) };
}
