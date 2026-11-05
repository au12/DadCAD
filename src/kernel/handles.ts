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
import { anyPerp, bboxOf, classifyPrintEdges, cylinderIsInternal, faceNormal, nearestEdge, nearestFace, type BodyState } from "./engine";

export interface HandleGeom {
  /** the field the drag edits — and the one the panel focuses when the drag ends */
  key: string;
  /** current value, in mm (lengths) or degrees (angles) */
  value: number;
  /** a length (mm), an angle (degrees), a whole number, or a scale factor */
  unit: "len" | "angle" | "count" | "factor";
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
  /** how it's drawn and held: an arrow (the default), or a shape that looks like what it changes (see HandleLook) */
  look?: HandleLook;
  /** dragging it also changes these fields, each to `from` + `rate` × the change (a band's near end keeps its far end
   *  where it is); `from` is the field's value as the handle shows it */
  also?: { key: string; from: number; rate: number }[];
  /** set on the feature when a drag starts (a full-length band dragged at one end stops being full length) */
  set?: Record<string, unknown>;
}

/**
 * The shapes a size can take on the model, beyond the arrow — each one looks like what it changes:
 * - ring: the round edge itself, with a grip that goes where it reads best and drags straight out from the centre
 *   (`rate` is the radius's change per +1). `centerRate`: how the centre moves per +1; `screen`: lies square to your
 *   view (a sphere's outline).
 * - band: a stretch of a shaft (knurl, thread) — its near end, far end, the band itself (slides it) and, for a
 *   knurl, a tooth for the depth. `zEnd` is where "from the top" counts from, along `dir` from `loc`.
 * - profile: the rounding (or bevel) drawn across the corner `m`, between the faces running off along `u1`, `u2`.
 * - tab: a tab on the edge of a plane square (`size` across, centred on `center`), dragged square to it.
 * - caliper: two jaws across a wall at `m`, the inner one moving along `u`; they stand out of the opening along `up`.
 * - arc: a turn (with `turn`): the sweep from where the value is `zero`, round to the grip.
 * - corner: a corner of a frame (`frame`: its lines), dragged away from `origin` to grow it all.
 * - ghost: copies along a line from `from`, `n` of them (the grip is on the last).
 * - count: a − n + chip, for a whole number.
 */
export type HandleLook =
  | { kind: "ring"; center: Vec3; normal: Vec3; radius: number; centerRate?: Vec3; screen?: boolean }
  | { kind: "band"; part: "near" | "far" | "body" | "tooth"; loc: Vec3; dir: Vec3; radius: number; internal: boolean; zEnd: number; zMin: number;
      texture: "diamond" | "straight" | "helix"; pitch: number; angle: number; still?: boolean }
  | { kind: "profile"; m: Vec3; u1: Vec3; u2: Vec3; bevel: boolean }
  | { kind: "tab"; center: Vec3; normal: Vec3; u: Vec3; v: Vec3; size: number; outline?: boolean }
  | { kind: "caliper"; m: Vec3; u: Vec3; up: Vec3 }
  | { kind: "arc"; zero: number; ring?: boolean; roof?: { up: Vec3; flat: boolean } }
  | { kind: "corner"; origin: Vec3; frame: Vec3[][] }
  | { kind: "ghost"; from: Vec3; dir: Vec3; n: number }
  | { kind: "count"; min: number; max?: number; step: number; odd?: boolean };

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
      out.push({ key: "angle", value: ang, unit: "angle", at, axis: (ang < 0 ? neg(tangent) : tangent), rate: 1, min: -360, max: 360, nonZero: true, turn: { center, axis: ax }, look: { kind: "arc", zero: 0 } });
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
      /**
       * A diameter as a ring on the round rim it sizes — one on each of the rims given (the one facing you shows) —
       * with a grip that drags straight out from the middle. `centerRate`: how the ring's centre moves per +1 (a ball
       * sitting on its plane grows upwards).
       */
      const ring = (key: string, value: number, r: number, rims: [number, Vec3][], o: { centerRate?: Vec3; min?: number } = {}) => {
        if (!isFinite(value) || !isFinite(r)) return;
        for (const [z, nz] of rims) {
          const n = P.dir(nz);
          out.push({ key, value, unit: "len", at: P.pt([r, 0, z]), axis: P.dir(X), rate: 0.5, min: o.min ?? 0.01, prefix: "Ø",
            ...(rims.length > 1 ? { group: key, facing: n } : {}),
            look: { kind: "ring", center: P.pt([0, 0, z]), normal: n, radius: Math.max(0, r), ...(o.centerRate ? { centerRate: o.centerRate } : {}) } });
        }
      };
      /** a whole number as a − n + chip, near `lp` */
      const count = (key: string, value: number, lp: Vec3, look: { min: number; max?: number; step?: number; odd?: boolean }) => {
        if (!isFinite(value)) return;
        out.push({ key, value, unit: "count", at: P.pt(lp), axis: P.dir(Z), rate: 1, look: { kind: "count", step: 1, ...look } });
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
          ring("params.diameter", p("diameter"), r, [[z0(h) + h, Z], [z0(h), neg(Z)]]);
          height(h);
          if (f.shape === "prism") count("params.sides", Math.round(p("sides")), [0, 0, z0(h) + h / 2], { min: 3, max: 64 });
          break;
        }
        case "tube": {
          const h = p("height");
          ring("params.diameter", p("diameter"), p("diameter") / 2, [[z0(h) + h, Z], [z0(h), neg(Z)]]);
          ring("params.inner", p("inner"), p("inner") / 2, [[z0(h) + h, Z], [z0(h), neg(Z)]]);
          height(h);
          break;
        }
        case "sphere": {
          // its outline, square to your view (a ball sitting on its plane grows upwards: its middle rises as it grows)
          const d = p("diameter"), r = d / 2, zc = z0(d) + r;
          if (isFinite(d)) out.push({ key: "params.diameter", value: d, unit: "len", at: P.pt([r, 0, zc]), axis: P.dir(X), rate: 0.5, min: 0.01, prefix: "Ø",
            look: { kind: "ring", center: P.pt([0, 0, zc]), normal: P.dir(Z), radius: r, screen: true, ...(f.centered ? {} : { centerRate: scale(P.dir(Z), 0.5) }) } });
          break;
        }
        case "cone": {
          const h = p("height");
          ring("params.diameter", p("diameter"), p("diameter") / 2, [[z0(h), neg(Z)]]);
          ring("params.top", p("top"), p("top") / 2, [[z0(h) + h, Z]], { min: 0 });
          height(h);
          break;
        }
        case "torus": {
          const R0 = p("diameter") / 2, t = p("tube"), zc = z0(t) + t / 2;
          ring("params.diameter", p("diameter"), R0 + t / 2, [[zc, Z]]);
          // the tube's size: a small ring round the tube, where you see it square on (one of four places round it)
          if (isFinite(t)) for (const e of [X, Y, neg(X), neg(Y)] as Vec3[]) {
            const tan = P.dir(cross(Z, e));
            out.push({ key: "params.tube", value: t, unit: "len", at: P.pt(add(scale(e, R0), [0, 0, zc + t / 2])), axis: P.dir(Z), rate: 0.5, min: 0.01, prefix: "Ø", group: "params.tube", facing: tan,
              look: { kind: "ring", center: P.pt(add(scale(e, R0), [0, 0, zc])), normal: tan, radius: t / 2, ...(f.centered ? {} : { centerRate: scale(P.dir(Z), 0.5) }) } });
          }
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
      // the rounding (or bevel) drawn across the corner, with a ball on it that drags in along the corner's bisector
      lin(f.type === "fillet" ? "radius" : "distance", v, add(fr.m, scale(bis, rate * v)), bis, rate, { min: 0.01, look: { kind: "profile", m: fr.m, u1: fr.u1, u2: fr.u2, bevel: f.type === "chamfer" } });
      break;
    }
    case "printRound": {
      // one ball for each kind of edge it rounds — upright, top, bottom — on a long edge of that kind (of a few, the
      // one facing you shows)
      const bid = f.bodies[0]; const b = bid ? before.get(bid) : undefined; if (!b) break;
      const kinds: { key: string; v: number; bevel: boolean; edges: { m: Vec3; u1: Vec3; u2: Vec3; l: number }[] }[] =
        [{ key: "vertical", v: E(f.vertical || "0"), bevel: false, edges: [] }, { key: "top", v: E(f.top || "0"), bevel: false, edges: [] }, { key: "bottom", v: E(f.bottom || "0"), bevel: true, edges: [] }];
      // (the same sorting into kinds the step itself uses; the longest few of each)
      const cls = classifyPrintEdges(b.shape).map((c) => { let l = 0; try { l = R.measureLength(c.e); } catch { /* */ } return { ...c, l }; }).sort((p, q) => q.l - p.l);
      for (const c of cls) {
        const k = c.kind === "vertical" ? 0 : c.kind === "top" ? 1 : c.kind === "bottom" || c.kind === "bed" ? 2 : -1;
        if (k < 0 || kinds[k].edges.length >= 4) continue;
        const fr = edgeFrame(b.shape, c.e.pointAt(0.5).toTuple() as Vec3); if (!fr) continue;
        kinds[k].edges.push({ ...fr, l: c.l });
        if (kinds.every((x) => x.edges.length >= 4)) break;
      }
      for (const kd of kinds) for (const fr of kd.edges) {
        const alpha = Math.acos(Math.max(-1, Math.min(1, dot(fr.u1, fr.u2))));
        if (!(alpha > 0.05 && alpha < Math.PI - 0.05)) continue;
        const bis = norm(add(fr.u1, fr.u2));
        const rate = kd.bevel ? Math.cos(alpha / 2) : 1 / Math.sin(alpha / 2) - 1;
        lin(kd.key, kd.v, add(fr.m, scale(bis, rate * kd.v)), bis, rate, { min: 0, group: kd.key, facing: neg(bis), look: { kind: "profile", m: fr.m, u1: fr.u1, u2: fr.u2, bevel: kd.bevel } });
      }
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
      // a caliper across the wall at the rim of the opening: the outer jaw on the outside, the inner one where the
      // wall ends (the wall grows inwards from the outside); its jaws stand out of the opening
      let up: Vec3; try { up = faceNormal(face, m); } catch { up = cross(t, u); }
      lin("thickness", th, add(m, scale(u, th)), u, 1, { min: 0.01, look: { kind: "caliper", m, u, up: norm(up) } });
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
      // the diameter: a ring on the hole's own edge, its grip clear of the move dot in the middle (a slot is straight-
      // sided: arrows across it; a block magnet's pocket has no diameter)
      if (!f.tapped && f.kind === "slot") for (const e of diag) lin("diameter", d, add(add(T, scale(e, d / 2)), scale(n, up)), e, 0.5, { group: "diameter", facing: neg(e), min: 0.01, prefix: "Ø" });
      else if (!f.tapped && f.kind !== "blockMagnet" && isFinite(d)) {
        // (where the bore starts: at the face, or at the foot of a counterbore, countersink, nut pocket or seat)
        let head = 0;
        try {
          if (f.kind === "counterbore" || f.kind === "bearing") head = E(f.cbDepth);
          else if (f.kind === "nutTrap") head = E(f.nutDepth ?? "0");
          else if (f.kind === "countersink") head = Math.max(0, (E(f.csDiameter) - d) / 2) / Math.tan((Math.max(1, A(f.csAngle || "90")) * Math.PI) / 360);
        } catch { head = 0; }
        if (!isFinite(head) || head < 0 || (!f.through && head >= E(f.depth))) head = 0;
        const c = add(T, scale(n, head > 0 ? -head : up));
        out.push({ key: "diameter", value: d, unit: "len", at: add(c, scale(xd, d / 2)), axis: xd, rate: 0.5, min: 0.01, prefix: "Ø",
          look: { kind: "ring", center: c, normal: n, radius: d / 2 } });
      }
      if (!f.through) lin("depth", E(f.depth), sub(T, scale(n, E(f.depth))), neg(n), 1, { min: 0.01 });
      if (f.kind === "crushRibs") {
        const nr = Math.max(3, Math.min(8, Math.round(evaluate(f.ribs || "4", { ...ctx, angle: true }))));
        out.push({ key: "ribs", value: nr, unit: "count", at: add(T, scale(n, up)), axis: n, rate: 1, look: { kind: "count", min: 3, max: 8, step: 1 } });
      }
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
      // a band round the shaft over the stretch it covers, drawn with the knurl or the thread: drag either end to
      // make it longer or shorter there (the other end stays put), or the band itself to slide it along; a knurl
      // also has a tooth for its depth. A full-length band can be dragged at its ends too: it stops being full length.
      const MINL = 0.5, span = full;
      const off = ff.full ? 0 : Math.min(Math.max(0, E(ff.offset || "0")), Math.max(0, span - MINL));
      const L = ff.full ? span : Math.max(Math.min(MINL, span), Math.min(span - off, E(ff.length)));
      if (!isFinite(off) || !isFinite(L)) break;
      const spec = f.type === "thread" ? (f as any).spec : null;
      let pitch = 1.5, angle = 30;
      try { pitch = f.type === "knurl" ? E(ff.pitch) : evaluate(String(spec?.pitch ?? "1.5"), { ...ctx, units: "mm" }); } catch { /* */ }
      try { angle = f.type === "knurl" ? A(ff.angle || "30") : 0; } catch { /* */ }
      const base = { loc, dir, radius, internal, zEnd: zmax, zMin: zmin, pitch: isFinite(pitch) && pitch > 0 ? pitch : 1.5, angle,
        texture: (f.type === "thread" ? "helix" : ff.pattern === "straight" ? "straight" : "diamond") as "helix" | "straight" | "diamond" };
      const on = (z: number) => add(add(loc, scale(dir, z)), scale(anyPerp(dir), radius));
      const unfull = ff.full ? { set: { full: false } } : {};
      // (from the top: the near end's distance from the shaft's end; the length runs on from there)
      out.push({ key: "offset", value: off, unit: "len", at: on(zmax - off), axis: neg(dir), rate: 1, min: 0, max: Math.max(0, off + L - MINL),
        also: [{ key: "length", from: L, rate: -1 }], ...unfull, look: { kind: "band", part: "near", ...base } });
      out.push({ key: "length", value: L, unit: "len", at: on(zmax - off - L), axis: neg(dir), rate: 1, min: Math.min(MINL, span), max: span - off,
        ...(ff.full ? { also: [{ key: "offset", from: 0, rate: 0 }] } : {}), ...unfull, look: { kind: "band", part: "far", ...base } });
      out.push({ key: "offset", value: off, unit: "len", at: on(zmax - off - L / 2), axis: neg(dir), rate: 1, min: 0, max: Math.max(0, span - L),
        also: [{ key: "length", from: L, rate: 0 }], look: { kind: "band", part: "body", ...base, ...(ff.full || span - L < 0.01 ? { still: true } : {}) } });
      if (f.type === "knurl") {
        const depth = E(ff.depth);
        if (isFinite(depth)) out.push({ key: "depth", value: depth, unit: "len", at: on(zmax - off - L / 2), axis: neg(anyPerp(dir)), rate: 1, min: 0.05, max: radius * 0.6, look: { kind: "band", part: "tooth", ...base } });
      }
      break;
    }
    case "move": break; // moved and turned with the position control (featureGizmo)
    case "pattern": {
      const bx0 = unionBox(before, f.bodies); if (!bx0) break;
      const C0 = mid(bx0);
      const ax = (k: string): Vec3 => { try { return namedOrConstructAxis(k, inp.constructs).dir; } catch { return Z; } };
      const N = (x: string) => Math.max(1, Math.round(evaluate(x || "1", { ...ctx, angle: true })));
      /** a − n + chip for a count, at `p` */
      const chip = (key: string, n: number, p: Vec3) => { if (isFinite(n)) out.push({ key, value: n, unit: "count", at: p, axis: Z, rate: 1, look: { kind: "count", min: 1, max: 200, step: 1 } }); };
      if (f.kind === "linear") {
        // the copies along their line, ticked where each one is, with a grip on the last that sets the spacing (and the
        // count on a chip half-way along)
        const row = (cKey: string, sKey: string, n: number, sp: number, d: Vec3) => {
          if (n > 1 && isFinite(sp)) { const sg = Math.sign(sp) || 1; lin(sKey, sp, add(C0, scale(d, sp * (n - 1))), scale(d, sg), sg * (n - 1), { look: { kind: "ghost", from: C0, dir: d, n } }); }
          chip(cKey, n, add(C0, scale(d, (isFinite(sp) ? sp : 0) * (n - 1) / 2)));
        };
        row("count", "spacing", N(f.count), E(f.spacing || "0"), ax(f.dir));
        if (f.dir2 !== "none") row("count2", "spacing2", N(f.count2), E(f.spacing2 || "0"), ax(f.dir2));
      } else {
        // round an axis: the count on a chip in the middle, and (short of a full turn) a grip on the last copy that
        // turns the copies round further
        const a = namedOrConstructAxis(f.axis, inp.constructs);
        let c: Vec3;
        try { c = a.origin ?? (f.centerPoint && inp.constructs.get(f.centerPoint)?.kind === "point" ? (inp.constructs.get(f.centerPoint) as { p: Vec3 }).p : (f.center.map((x) => E(x || "0")) as Vec3)); } catch { break; }
        const d = norm(a.dir), n = N(f.count);
        const total = A(f.angle || "360");
        const hub = add(c, scale(d, dot(sub(C0, c), d)));
        chip("count", n, hub);
        if (n > 1 && isFinite(total) && Math.abs(total) < 359.999 && len3(sub(C0, hub)) > 1e-6) {
          const at = add(c, rotateAbout(sub(C0, c), d, total));
          const tangent = norm(cross(d, sub(at, hub)));
          out.push({ key: "angle", value: total, unit: "angle", at, axis: total < 0 ? neg(tangent) : tangent, rate: 1, min: -359, max: 359, nonZero: true, turn: { center: hub, axis: d }, look: { kind: "arc", zero: 0 } });
        }
      }
      break;
    }
    case "mirror": case "split": {
      const ids = f.type === "mirror" ? f.bodies : [f.body];
      const bx0 = unionBox(before, ids); if (!bx0) break;
      let mp: { origin: Vec3; normal: Vec3; xDir: Vec3 };
      try { mp = namedOrConstructPlane(f.plane, inp.constructs); } catch { break; }
      const nv = norm(mp.normal);
      const off = E(f.offset || "0");
      const C0 = mid(bx0);
      // a tab on the edge of the plane square drawn for it (centred on the bodies, as seen on the plane — see
      // App.toolGuides), dragged square to the plane
      const center = add(sub(C0, scale(nv, dot(sub(C0, mp.origin), nv))), scale(nv, off));
      const size = Math.max(10, len3(sub(bx0[1], bx0[0])) * 1.15);
      const xd = norm(sub(mp.xDir, scale(nv, dot(mp.xDir, nv)))), yd = norm(cross(nv, xd));
      lin("offset", off, center, nv, 1, { look: { kind: "tab", center, normal: nv, u: xd, v: yd, size } });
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
        const xd = norm(g.plane.xDir), yd = norm(cross(n, xd));
        lin("distance", d, g.at, scale(base, Math.sign(d) || 1), Math.sign(d) || 1, { look: { kind: "tab", center: g.at, normal: scale(base, Math.sign(d) || 1), u: xd, v: yd, size: g.size } });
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
      const cut = f.op === "cut";
      const lb = localBox.get(f.id);
      if (lb && size > 0) {
        // a grip on the corner of the text's box that's furthest from where it's placed: drag it out to make the
        // letters bigger (they grow about that point, keeping their shape)
        const z = cut ? 0 : depth;
        const cs: [number, number][] = [[lb[1][0], lb[1][1]], [lb[0][0], lb[1][1]], [lb[1][0], lb[0][1]], [lb[0][0], lb[0][1]]];
        const far = cs.reduce((a, b) => (Math.hypot(b[0], b[1]) > Math.hypot(a[0], a[1]) + 1e-6 ? b : a));
        const dl = Math.hypot(far[0], far[1]);
        if (dl > 1e-6) lin("size", size, P.pt([far[0], far[1], z]), P.dir([far[0] / dl, far[1] / dl, 0]), dl / size, { min: 0.1,
          look: { kind: "corner", origin: P.pt([0, 0, z]), frame: [[...cs.slice(0, 2), cs[3], cs[2], cs[0]].map(([x, y]) => P.pt([x, y, z]))] } });
      } else lin("size", size, P.pt([0, (size * k) / 2, 0]), P.dir(Y), k / 2, { min: 0.1 });
      lin("depth", depth, P.pt([0, 0, cut ? -depth : depth]), P.dir(cut ? neg(Z) : Z), 1, { min: 0.05 });
      break;
    }
    case "draft": {
      // the first wall, turned on its hinge where it meets the plane that keeps its size: an arc from upright round to
      // the wall as it's tapered, with a grip on it
      const ref = f.faces[0]; if (!ref) break;
      const b = before.get(ref.body); if (!b) break;
      const face = nearestFace(b.shape, ref.p); if (!face || face.geomType !== "PLANE") break;
      const pax: Vec3 = f.pull === "X" ? X : f.pull === "Y" ? Y : Z;
      const dir = f.flip ? neg(pax) : pax;
      const bb = bboxOf(b.shape);
      const corners: Vec3[] = [];
      for (const x of [bb[0][0], bb[1][0]]) for (const y of [bb[0][1], bb[1][1]]) for (const z of [bb[0][2], bb[1][2]]) corners.push([x, y, z]);
      const vals = corners.map((p) => dot(p, dir));
      const level = f.neutral === "top" ? Math.max(...vals) : Math.min(...vals);
      const pc = face.center.toTuple() as Vec3;
      let nf: Vec3; try { nf = faceNormal(face, pc); } catch { break; }
      nf = norm(sub(nf, scale(dir, dot(nf, dir))));
      if (!(len3(nf) > 0.5)) break;
      const hgt = dot(pc, dir) - level;
      if (Math.abs(hgt) < 1e-6) break;
      const c = sub(pc, scale(dir, hgt));
      const ang = A(f.angle);
      // which way a positive angle tips it: read off the tapered wall (the step decides), else narrower going away
      let a = norm(cross(nf, dir));
      if (hgt < 0) a = neg(a);
      try {
        const fa = after.get(ref.body) ? nearestFace(after.get(ref.body)!.shape, pc) : null;
        if (fa && fa.geomType === "PLANE" && Math.abs(ang) > 0.05) {
          const n2 = faceNormal(fa, fa.center.toTuple() as Vec3);
          const w = norm(sub(scale(dir, Math.sign(hgt)), scale(n2, dot(scale(dir, Math.sign(hgt)), n2))));
          const guess = rotateAbout(scale(dir, Math.sign(hgt)), a, ang);
          if (dot(guess, w) < dot(rotateAbout(scale(dir, Math.sign(hgt)), neg(a), ang), w)) a = neg(a);
        }
      } catch { /* (as guessed) */ }
      const at = add(c, rotateAbout(scale(dir, hgt), a, ang));
      const tangent = norm(cross(a, sub(at, c)));
      out.push({ key: "angle", value: ang, unit: "angle", at, axis: ang < 0 ? neg(tangent) : tangent, rate: 1, min: -44.9, max: 44.9, nonZero: true, turn: { center: c, axis: a }, look: { kind: "arc", zero: 0 } });
      break;
    }
    case "teardrop": {
      // a grip where the roof leaves the hole: round the hole's edge from the top, it sets the roof's slope (the roof
      // runs from there to its point, drawn dashed). At whichever end of the hole faces you.
      const ref = f.faces[0]; if (!ref) break;
      const b = before.get(ref.body); if (!b) break;
      const face = nearestFace(b.shape, ref.p); if (!face || face.geomType !== "CYLINDRE") break;
      const cyl = (face as any)._geomAdaptor().Cylinder(), axc = cyl.Axis();
      const loc: Vec3 = [axc.Location().X(), axc.Location().Y(), axc.Location().Z()];
      const a = norm([axc.Direction().X(), axc.Direction().Y(), axc.Direction().Z()] as Vec3), r = cyl.Radius() as number;
      const upIn = sub(f.up, scale(a, dot(f.up, a)));
      if (Math.hypot(...upIn) < 0.25) break;
      const upv = norm(upIn), side = cross(a, upv);
      const { vMin, vMax } = (face as any).UVBounds as { vMin: number; vMax: number };
      const beta = A(f.angle || "45");
      for (const [v, fc] of [[vMin, neg(a)], [vMax, a]] as [number, Vec3][]) {
        const cc = add(loc, scale(a, v));
        const at = add(cc, scale(add(scale(upv, Math.cos((beta * Math.PI) / 180)), scale(side, Math.sin((beta * Math.PI) / 180))), r));
        out.push({ key: "angle", value: beta, unit: "angle", at, axis: norm(cross(a, sub(at, cc))), rate: 1, min: 30, max: 70, group: "angle", facing: fc,
          turn: { center: cc, axis: a }, look: { kind: "arc", zero: 0, ring: true, roof: { up: upv, flat: !!f.flat } } as HandleLook });
      }
      break;
    }
    case "scale": {
      // a grip on the corner of the bodies' box furthest from the point they grow about: drag it out to scale up
      const bx0 = unionBox(before, f.bodies); if (!bx0) break;
      const k = evaluate(f.factor || "1", { ...ctx, angle: true });
      if (!(k > 0)) break;
      const c: Vec3 = f.about === "origin" ? [0, 0, 0] : [(bx0[0][0] + bx0[1][0]) / 2, (bx0[0][1] + bx0[1][1]) / 2, bx0[0][2]];
      const cs: Vec3[] = [];
      for (const z of [bx0[1][2], bx0[0][2]]) for (const y of [bx0[0][1], bx0[1][1]]) for (const x of [bx0[1][0], bx0[0][0]]) cs.push([x, y, z]);
      const far = cs.reduce((p, q) => (len3(sub(q, c)) > len3(sub(p, c)) + 1e-6 ? q : p));
      const dl = len3(sub(far, c)); if (!(dl > 1e-6)) break;
      const at = add(c, scale(sub(far, c), k));
      // the box's edges, as it is now
      const S = (p: Vec3) => add(c, scale(sub(p, c), k));
      const [l, h] = bx0, P8 = (i: number): Vec3 => S([i & 1 ? h[0] : l[0], i & 2 ? h[1] : l[1], i & 4 ? h[2] : l[2]]);
      const edges: Vec3[][] = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]].map(([i, j]) => [P8(i), P8(j)]);
      out.push({ key: "factor", value: k, unit: "factor", at, axis: norm(sub(far, c)), rate: dl, min: 0.01, max: 1000, look: { kind: "corner", origin: c, frame: edges } });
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
        // the bore: a ring on its rim (top or bottom, whichever faces you); the teeth: a chip by the gear's edge
        for (const [z, nz] of [[lb[1][2], Z], [lb[0][2], neg(Z)]] as [number, Vec3][]) {
          if (isFinite(bore)) out.push({ key: "bore", value: bore, unit: "len", at: P.pt([bore / 2, 0, z]), axis: P.dir(X), rate: 0.5, min: 0, prefix: "Ø", group: "bore", facing: P.dir(nz),
            look: { kind: "ring", center: P.pt([0, 0, z]), normal: P.dir(nz), radius: Math.max(0, bore / 2) } });
        }
        const nt = Math.round(evaluate(ff.teeth || "20", { ...ctx, angle: true }));
        if (isFinite(nt)) out.push({ key: "teeth", value: nt, unit: "count", at: P.pt([0, -ra, lb[1][2]]), axis: P.dir(Z), rate: 1, look: { kind: "count", min: 6, max: 300, step: 1 } });
      } else if (f.type === "hinge") {
        const L = E(ff.length), W = E(ff.width), t = E(ff.thickness), D = E(ff.diameter);
        face("length", L, [L, -W * 0.6, t / 2], X, 1, 0);
        face("length", L, [0, -W * 0.6, t / 2], neg(X), 0, 1);
        face("width", W, [L / 2, W, t / 2], Y, 1, 1);
        face("width", W, [L / 2, -W, t / 2], neg(Y), 1, 1);
        void t;
        // the knuckles: a ring round the barrel at the end facing you (it grows up from the plane it sits on), and
        // how many on a chip over the middle; the leaves' thickness and the clearance are in the picture in Parameters
        const n = Math.max(3, Math.round(evaluate(ff.knuckles, { ...ctx, angle: true })) | 1);
        if (isFinite(D)) for (const [x, nx] of [[0, neg(X)], [L, X]] as [number, Vec3][]) {
          out.push({ key: "diameter", value: D, unit: "len", at: P.pt([x, D / 2, D / 2]), axis: P.dir(Y), rate: 0.5, min: 0.5, prefix: "Ø", group: "diameter", facing: P.dir(nx),
            look: { kind: "ring", center: P.pt([x, 0, D / 2]), normal: P.dir(nx), radius: D / 2, centerRate: scale(P.dir(Z), 0.5) } });
        }
        out.push({ key: "knuckles", value: n, unit: "count", at: P.pt([L / 2, 0, D]), axis: P.dir(Z), rate: 1, look: { kind: "count", min: 3, max: 15, step: 2, odd: true } });
      } else {
        // its length and width on the model; the hook's shape (thickness, overhang, angles, root) is in the picture
        const L = E(ff.length), t = E(ff.thickness), w = E(ff.width);
        face("length", L, [t / 2, 0, lb[1][2]], Z, 1, 0);
        face("width", w, [t / 2, w / 2, L * 0.4], Y, 0.5, 0.5);
        face("width", w, [t / 2, -w / 2, L * 0.4], neg(Y), 0.5, 0.5);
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
