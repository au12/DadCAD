// What Measure says about one face or edge, worked out from the kernel's own surfaces and curves: what kind of thing it is,
// its sizes, and how thick the part is where it was tapped. In plain words it's core/measure.ts; how it's shown is
// ui/measure.ts.
import type { Edge, Face, Shape } from "./geom/api";
import { K } from "./geom";
import type { About } from "../core/measure";
import type { Vec3 } from "../core/types";
import type { BodyMesh } from "./engine";
import { exitFrom } from "../view/thin";

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const at = (a: Vec3, d: Vec3, t: number): Vec3 => [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** a face's outer straight or round outline, as sizes: a rectangle's two sides, a disc's diameter */
function outline(f: Face): Pick<About, "w" | "h" | "dia"> {
  const es = f.edges;
  const rims = es.filter((e) => e.geomType === "CIRCLE" && len(sub(e.startPoint as Vec3, e.endPoint as Vec3)) < 1e-6);
  // (a disc, with or without holes in it: the biggest rim goes round everything else)
  if (rims.length && rims.length === es.length) {
    const rs = rims.map((e) => e.circle()).filter((c) => c).map((c) => ({ r: c!.radius, c: c!.center as Vec3 })).sort((a, b) => b.r - a.r), [o, ...rest] = rs;
    if (o && rest.every((x) => len(sub(x.c, o.c)) + x.r < o.r + 1e-6)) return { dia: 2 * o.r };
  }
  const lines = es.filter((e) => e.geomType === "LINE");
  if (lines.length < 4) return {};
  // (straight sides that run round one rectangle: two directions square to each other, everything else inside it)
  const long = lines.reduce((a, b) => (b.length > a.length ? b : a)), x = unit(sub(long.endPoint as Vec3, long.startPoint as Vec3));
  const n = unit(f.normalAt() as Vec3), y: Vec3 = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]], o = long.startPoint as Vec3;
  const pts = es.flatMap((e) => Array.from({ length: 9 }, (_, i) => sub(e.pointAt(i / 8) as Vec3, o)).map((p) => [dot(p, x), dot(p, y)]));
  const lo = [0, 1].map((k) => Math.min(...pts.map((p) => p[k]))), hi = [0, 1].map((k) => Math.max(...pts.map((p) => p[k]))), w = hi[0] - lo[0], h = hi[1] - lo[1];
  const on = (e: Edge, k: number, v: number) => [e.startPoint, e.endPoint].every((p) => Math.abs(dot(sub(p as Vec3, o), k ? y : x) - v) < 1e-5);
  const side = (k: number, v: number) => lines.filter((e) => on(e, k, v)).reduce((s, e) => s + e.length, 0);
  const whole = side(1, lo[1]) > 0.5 * w && side(1, hi[1]) > 0.5 * w && side(0, lo[0]) > 0.5 * h && side(0, hi[0]) > 0.5 * h;
  return whole ? { w: Math.max(w, h), h: Math.min(w, h) } : {};
}

/** how far it is through the part from a point on its surface, straight in; `mesh`: the body as it's drawn, which says what's hit */
function through(shape: Shape, mesh: BodyMesh, f: Face, p: Vec3): About["wall"] | undefined {
  // (the point on the true surface, and the way in from it)
  const near = K.closest(K.vertex(p), f), from = (near?.p2 as Vec3 | undefined) ?? p, n = unit(f.normalAt(from) as Vec3), d: Vec3 = [-n[0], -n[1], -n[2]];
  const hit = exitFrom(mesh, from, d); if (!hit) return undefined;
  const far = shape.faces[hit.face]; if (!far) return undefined;
  // the triangles only say roughly where: put on the true surface along the same line, by stepping to it (it halves its digits' error each time)
  let t = hit.t;
  for (let i = 0; i < 6; i++) {
    const x = at(from, d, t), c = K.closest(K.vertex(x), far); if (!c || c.d < 1e-7) break;
    const m = unit(sub(c.p2 as Vec3, x)), k = dot(d, m); if (Math.abs(k) < 0.05) break;
    const next = t + c.d / k; if (!(next > 0) || Math.abs(next - hit.t) > 0.3 * hit.t + 0.2) return { d: hit.t, from, to: at(from, d, hit.t) };
    t = next;
  }
  return t > 1e-4 ? { d: t, from, to: at(from, d, t) } : undefined;
}

export function aboutFace(shape: Shape, mesh: BodyMesh | undefined, f: Face, p: Vec3 | null): About {
  const s = f.surface(), area = f.area(), out: About = { what: "curved", area };
  if (s.type === "PLANE") Object.assign(out, { what: "flat" }, outline(f));
  else if (s.type === "CYLINDRE") {
    // (how much of the way round it goes: its area over a whole one's)
    const deep = s.axialMax - s.axialMin, round = area / (2 * Math.PI * s.radius * Math.max(deep, 1e-9)), whole = round > 0.7;
    Object.assign(out, whole ? { what: s.internal ? "hole" : "post", dia: 2 * s.radius, deep } : { what: s.internal ? "hollow" : "rounded", radius: s.radius });
    if (whole && s.internal && mesh) {
      // through: nothing in the way along its middle, either way
      const mid = at(s.origin as Vec3, unit(s.axis as Vec3), (s.axialMin + s.axialMax) / 2), a = unit(s.axis as Vec3);
      out.through = !exitFrom(mesh, mid, a, true) && !exitFrom(mesh, mid, [-a[0], -a[1], -a[2]], true);
    }
  } else if (s.type === "SPHERE") Object.assign(out, { what: "ball", dia: 2 * s.radius });
  else if (s.type === "CONE") {
    const rims = f.edges.filter((e) => e.geomType === "CIRCLE").map((e) => 2 * (e.circle()?.radius ?? 0)).sort((a, b) => b - a);
    Object.assign(out, { what: "cone", angle: (Math.abs(s.semiAngle) * 360) / Math.PI }, rims.length ? { dia: rims[0], ...(rims.length > 1 && rims[0] - rims[1] > 1e-6 ? { small: rims[1] } : {}) } : {});
  }
  if (p && mesh) try { const w = through(shape, mesh, f, p); if (w) out.wall = w; } catch { /* then that isn't said */ }
  return out;
}

/** `length`: all of it, when the kernel cut one curve in two */
export function aboutEdge(e: Edge, length: number): About {
  const c = e.geomType === "CIRCLE" ? e.circle() : null, r = c?.radius;
  if (r) return Math.abs(length - 2 * Math.PI * r) < 1e-6 * r + 1e-9 ? { what: "circle", dia: 2 * r, length } : { what: "arc", radius: r, length };
  return { what: e.geomType === "LINE" ? "line" : "curve", length };
}
