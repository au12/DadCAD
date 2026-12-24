// Hollowing a part from what a wall is: everything within its thickness of a face that stays. Each such face gives a
// slab (a flat one pushed in, a round one a band turned about its axis), faces meeting at an inside corner a wedge
// between their slabs so the cavity's corner is sharp, and what's left of the part when all of those are taken away is
// the cavity. Slower than the kernel's own shell, which moves every face at once and works out where they meet again;
// but it's plain cuts all the way, so it still works where a bevel or a round is smaller than the wall and has nothing
// left of it inside, a boss stands on the opening, or a part overhangs. The engine turns to it when the kernel's own
// refuses, or gives something `checkShell` finds wrong.
import { K, within, type Edge, type Face, type OffsetMode, type Shape, type V2, type V3 } from "./geom";
import { add, cross, dot, len, norm, scale, sub } from "../core/vec";
import { about, meetings, rimPoints, sweepOf, turned, type Axis, type Meet, type Side } from "./meets";
import { checkShell, meshVolume, type Verdict } from "./verify";

/** said when a shape isn't one this can do (a freeform face, say) */
export class CantHollow extends Error {}

/**
 * `s` hollowed to walls `th` thick with `open` taken away: the kernel's own shell when it gives what was asked for, else
 * slab by slab, else an inside copy cut out (with sharp corners, as those two give; else with walls that go round an inside
 * corner). Each is looked at with `checkShell` before it's believed; null if none is right (never the nearest wrong one).
 */
export function hollow(s: Shape, open: Face[], th: number): Shape | null {
  const mesh = (x: Shape) => x.displayMesh({ tolerance: Math.min(0.05, th * 0.03), angularTolerance: 0.2 });
  const was = mesh(s), opened = new Set<number>(), v0 = meshVolume(was);
  s.faces.forEach((f, i) => { const g = was.faceGroups[i]; if (g && open.some((o) => o.isSame(f))) for (let k = g.start / 3; k < (g.start + g.count) / 3; k++) opened.add(k); });
  const good = (r: Shape | null): Shape | null => {
    if (!r || r.isNull || !r.faces.length || !r.isValid()) return null;
    const now = mesh(r); if (!(meshVolume(now) < v0 * 0.9995)) return null;
    // (a place that looks wrong is settled by the kernel, on the true surfaces)
    const kept = s.faces.filter((f) => !open.some((o) => o.isSame(f))), missing = r.contains && ((p: V3) => { if (r.contains!(p) !== false) return false; const v = K.vertex(p); try { return K.distance(v, r) > 0.02 * th && kept.some((f) => K.distance(v, f) < 0.97 * th); } finally { v.delete(); } });
    const v: Verdict = checkShell(was, (t) => opened.has(t), now, th, Math.min(0.05, th * 0.03), undefined, missing); return v.ok ? r : null;
  };
  for (const way of [() => s.shell(open, th), () => hollowBySlabs(s, open, th), () => insideCopy(s, open, th, "intersection"), () => insideCopy(s, open, th, "arc")]) {
    try { const r = within(() => good(way()), (x) => [x]); if (r) return r; } catch { /* the next way */ }
  }
  return null;
}
/** the part with an inside copy a wall smaller cut out of it; pushed out past the openings first, so the copy reaches them */
function insideCopy(s: Shape, open: Face[], th: number, mode: OffsetMode): Shape | null {
  let tall = s; for (const f of open) tall = tall.fuse(f.extrude(scale(norm(f.normalAt()), th * 1.5)));
  const inner = K.offsetSolid(tall, -th, mode); return inner ? s.cut(inner) : null;
}

const TAU = 2 * Math.PI;

/** The slab under a flat face: a hair proud of it, `th` deep. */
function flatSlab(f: Face, th: number, m: number): Shape {
  const n = norm(f.normalAt()); return (f.clone().translate(scale(n, m)) as Face).extrude(scale(n, -(th + m)));
}
/** The band under a face made by turning a line or an arc about an axis (a cylinder, cone, ball, ring or a turned surface). */
function roundSlab(f: Face, th: number, m: number): Shape {
  const s = f.surface(), rim = rimPoints(f), axes: Axis[] = [];
  if (s.type === "CYLINDRE" || s.type === "CONE") axes.push({ o: s.origin, d: norm(s.axis) });
  for (const e of f.edges) { const c = e.circle(); if (c) axes.push({ o: s.type === "SPHERE" ? s.center : c.center, d: norm(c.axis) }); }
  if (s.type === "SPHERE" && !axes.length) axes.push({ o: s.center, d: [0, 0, 1] });
  const grid = [0.1, 0.3, 0.5, 0.7, 0.9].flatMap((u) => [0.1, 0.3, 0.5, 0.7, 0.9].map((v) => f.pointOnSurface(u, v))), mid = f.pointOnSurface(0.5, 0.5);
  for (const x of axes) {
    const q = [...grid, ...rim].map((p) => { const a = about(x, p); return [a.r, a.z] as V2; });
    const size = Math.max(...q.map((p) => p[0]), Math.max(...q.map((p) => p[1])) - Math.min(...q.map((p) => p[1]))), tol = Math.max(2e-4, size * 2e-5);
    const at = about(x, mid), n = norm(f.normalAt(mid)), nr = dot(n, at.u), nz = dot(n, x.d);
    const { from, angle } = sweepOf(x, rim, mid), rimQ = rim.map((p) => { const a = about(x, p); return [a.r, a.z] as V2; });
    // a straight line in the half-plane beside the axis?
    if (q.every((p) => Math.abs((p[0] - at.r) * nr + (p[1] - at.z) * nz) < tol)) {
      const along: V2 = [-nz, nr], ts = rimQ.map((p) => (p[0] - at.r) * along[0] + (p[1] - at.z) * along[1]), t0 = Math.min(...ts), t1 = Math.max(...ts);
      const pt = (t: number, d: number): V2 => [at.r + along[0] * t - nr * d, at.z + along[1] * t - nz * d];
      let poly: V2[] = [pt(t0, -m), pt(t1, -m), pt(t1, th), pt(t0, th)];
      poly = clipAtAxis(poly); if (poly.length < 3) throw new CantHollow("a round face too small for its wall");
      return turned(x, (pen) => { let k = pen(poly[0]); for (const p of poly.slice(1)) k = k.lineTo(p); return k.close(); }, from, angle);
    }
    // an arc of a circle?
    const c = circleThrough(q); if (!c || !q.every((p) => Math.abs(Math.hypot(p[0] - c.x, p[1] - c.y) - c.r) < tol * 2)) continue;
    // the material inside the arc (a round over an edge) or outside it (one in a corner)
    const outwards = (at.r - c.x) * nr + (at.z - c.y) * nz > 0, r1 = outwards ? c.r + m : c.r + th, r0 = Math.max(0, outwards ? c.r - th : c.r - m);
    const a = (p: V2) => Math.atan2(p[1] - c.y, p[0] - c.x), am = a([at.r, at.z]), rel = rimQ.map((p) => { let d = a(p) - am; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU; return d; });
    const a0 = am + Math.min(...rel), a1 = am + Math.max(...rel); if (!(a1 - a0 > 1e-6) || a1 - a0 > 1.9 * Math.PI) continue;
    const on = (r: number, t: number): V2 => [Math.max(0, c.x + r * Math.cos(t)), c.y + r * Math.sin(t)];
    // (it mustn't cross the axis: a ring's band seldom does, a ball's ends on it)
    if ([a0, (a0 + a1) / 2, a1].some((t) => c.x + r1 * Math.cos(t) < -tol || c.x + r0 * Math.cos(t) < -tol)) continue;
    return turned(x, (pen) => {
      let k = pen(on(r1, a0)).arcTo(on(r1, a1), on(r1, (a0 + a1) / 2));
      if (r0 > 1e-6) k = k.lineTo(on(r0, a1)).arcTo(on(r0, a0), on(r0, (a0 + a1) / 2)); else k = k.lineTo([c.x, c.y]);
      return k.close();
    }, from, angle);
  }
  throw new CantHollow(`a face of a kind that can't be done this way (${f.geomType})`);
}
/** the part of a polygon at x ≥ 0 */
function clipAtAxis(p: V2[]): V2[] {
  const out: V2[] = [];
  p.forEach((a, i) => { const b = p[(i + 1) % p.length]; if (a[0] >= 0) out.push(a); if ((a[0] < 0) !== (b[0] < 0)) { const t = a[0] / (a[0] - b[0]); out.push([0, a[1] + t * (b[1] - a[1])]); } });
  return out.filter((a, i) => { const b = out[(i + 1) % out.length]; return Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-9; });
}
/** the circle that fits some points best; null if they're as good as in a line */
function circleThrough(q: V2[]): { x: number; y: number; r: number } | null {
  let sx = 0, sy = 0; for (const p of q) { sx += p[0]; sy += p[1]; } sx /= q.length; sy /= q.length;
  let uu = 0, vv = 0, uv = 0, a = 0, b = 0;
  for (const p of q) { const u = p[0] - sx, v = p[1] - sy, w = u * u + v * v; uu += u * u; vv += v * v; uv += u * v; a += w * u; b += w * v; }
  const D = 2 * (uu * vv - uv * uv); if (Math.abs(D) < 1e-12 * (uu + vv) ** 2) return null;
  const x = (a * vv - b * uv) / D, y = (b * uu - a * uv) / D; return { x: x + sx, y: y + sy, r: Math.sqrt(x * x + y * y + (uu + vv) / q.length) };
}

/**
 * What fills the gap between two slabs at an edge: the outline across it (from the edge), as offsets from the edge's middle.
 * It laps a little way (`lap`) under the slabs either side, where their faces are straight across the edge: ending level with
 * a slab's end, the cut had two faces in one place, and where a third touched them there it went wrong.
 */
function across(m: Meet, th: number, openA: boolean, openB: boolean, straight: (k: Side) => boolean, lap: number): V3[] | null {
  const A = m.a.n, B = m.b.n, ab = dot(A, B), flat = Math.abs(m.angle - Math.PI) < 1e-3;
  if (openA && openB) return null;
  const under = (k: Side) => add(scale(k.n, -th), scale(k.into, lap));
  if (!openA && !openB) {
    // an inside corner of the part: the slabs part there, and the walls run on until they meet. (A slot's edge, folded
    // back on itself, would have them meet far away: cut off square there.)
    if (flat || m.angle < Math.PI) return null;
    const k = 1 / (1 + ab), tip = scale(add(A, B), -th * Math.min(k, 3)), a = straight(m.a), b = straight(m.b);
    // (it starts in the open: past the edge, along the end of the slab it doesn't lap)
    const from: V3 = a && b ? scale(add(A, B), lap / Math.max(0.2, len(add(A, B)))) : a ? scale(B, lap) : b ? scale(A, lap) : [0, 0, 0];
    return [from, a ? under(m.a) : scale(A, -th), tip, b ? under(m.b) : scale(B, -th)];
  }
  // the rim of an opening, where the wall leans outwards: it runs on to the opening's own plane
  const k = openA ? m.b : m.a, o = openA ? m.a : m.b;
  if (m.angle < Math.PI / 2 + 1e-4 || m.angle > Math.PI - 0.02 || flat) return null;
  // (into the opening, as far as it takes to be `th` under the wall's face)
  const down = -dot(o.into, k.n); if (!(down > 1e-3)) return null;
  const deep = scale(k.n, -th), top = scale(o.into, th / down); if (!straight(k)) return [[0, 0, 0], deep, top];
  // (from above the opening over onto the slab's side, and straight down that: from the edge to under the slab, a crack a hundredth of a millimetre
  // wide was left between the two, a third of the way down)
  return [scale(o.n, lap), add(scale(k.into, lap), scale(k.n, lap)), under(k), add(top, scale(norm(sub(top, deep)), lap))];
}

/**
 * Behind a round smaller than the wall, where it runs smoothly into an opening. Nothing of such a round is left inside:
 * the wall behind it runs on as if it weren't there, straight up to the opening, as thick there as anywhere. (The round's
 * own slab stops at its middle, and the wall's where the round starts, which left the rim of a box with small rounds on
 * it cut thin: 1 mm of a 2 mm wall.) The outline across the edge, from its middle; null where there's nothing to add.
 */
function behindRound(s: Shape, m: Meet, meets: Meet[], isOpen: boolean[], th: number, proud: number): V3[] | null {
  if (isOpen[m.a.i] === isOpen[m.b.i] || Math.abs(m.angle - Math.PI) > 1e-3) return null;
  const o = isOpen[m.a.i] ? m.a : m.b, k = o === m.a ? m.b : m.a, f = s.faces[k.i];
  if (f.geomType === "PLANE") return null;
  // the round's other side, across from here, where it runs smoothly into the wall behind
  const t = norm(m.e.tangentAt(0.5));
  for (const w of meets) {
    const wall = w.a.i === k.i ? w.b : w.b.i === k.i ? w.a : null;
    if (!wall || w === m || isOpen[wall.i] || Math.abs(w.angle - Math.PI) > 1e-3 || w.e.geomType !== m.e.geomType) continue;
    const q = across1(w.e, m.p); if (!q || Math.abs(dot(sub(q, m.p), t)) > 1e-4) continue;
    // a true round between the two: its radius from how far it carries them apart, and its middle on the face
    const n = norm(s.faces[wall.i].normalAt(q)), turn = len(sub(o.n, n)); if (turn < 1e-3) continue;
    const r = len(sub(m.p, q)) / turn, c = sub(m.p, scale(o.n, r)); if (r >= th - 1e-6 || len(sub(add(c, scale(n, r)), q)) > 1e-4 * Math.max(1, r)) continue;
    const mid = K.vertex(add(c, scale(norm(add(o.n, n)), r))); try { if (K.distance(mid, f) > 1e-3) continue; } finally { mid.delete(); }
    // (from the edge to where it's a wall's thickness under the wall's face)
    const lean = -dot(o.into, n), far = (th + dot(sub(m.p, q), n)) / lean; if (!(lean > 1e-3) || !(far > 1e-6)) continue;
    const top = scale(o.n, proud), p1 = add(m.p, scale(o.into, far)), p2 = sub(q, scale(n, th)), down = len(sub(p2, p1)) > 1e-9 ? scale(norm(sub(p2, p1)), proud) : ([0, 0, 0] as V3);
    return [add(m.p, top), add(p1, top), add(p2, down), add(q, down)].map((x) => sub(x, m.p));
  }
  return null;
}
/** the point of a straight or round edge straight across from `p` */
function across1(e: Edge, p: V3): V3 | null {
  if (e.geomType === "LINE") { const a = e.startPoint, d = norm(sub(e.endPoint, a)); return add(a, scale(d, dot(sub(p, a), d))); }
  const c = e.circle(); if (!c) return null;
  const v = sub(p, c.center), d = norm(c.axis), flat = sub(v, scale(d, dot(v, d))); return len(flat) > 1e-9 ? add(c.center, scale(norm(flat), c.radius)) : null;
}

export function hollowBySlabs(s: Shape, open: Face[], th: number): Shape {
  const faces = s.faces, isOpen = faces.map((f) => open.some((o) => o.isSame(f))), proud = Math.min(0.2, th * 0.2);
  const meets = meetings(s), tools: { t: Shape; size: number }[] = [];
  faces.forEach((f, i) => { if (!isOpen[i]) tools.push({ t: f.geomType === "PLANE" ? flatSlab(f, th, proud) : roundSlab(f, th, proud), size: f.area() }); });
  for (const m of meets) {
    const line = m.e.geomType === "LINE", straight = (k: Side) => { const t = faces[k.i].geomType; return t === "PLANE" || (!line && (t === "CYLINDRE" || t === "CONE")); };
    const w = across(m, th, isOpen[m.a.i], isOpen[m.b.i], straight, proud / 2) ?? behindRound(s, m, meets, isOpen, th, proud); if (!w) continue;
    const at = m.e.pointAt(0.5);
    if (m.e.geomType === "LINE") {
      const a = m.e.startPoint, b = m.e.endPoint, v = sub(b, a);
      tools.push({ t: K.polygon(w.map((p) => add(a, p))).extrude(v), size: m.e.length * th });
    } else {
      const c = m.e.circle(); if (!c) throw new CantHollow("an inside corner along a curve");
      const x: Axis = { o: c.center, d: norm(c.axis) }, q = w.map((p) => { const g = about(x, add(at, p)); return [g.r, g.z] as V2; });
      // (the faces either side have to be round the same axis: a flat one square to it, a cylinder on it)
      if ([m.a, m.b].some((k) => Math.abs(dot(k.n, cross(x.d, about(x, at).u))) > 1e-4)) throw new CantHollow("an inside corner along a slanting curve");
      const { from, angle } = sweepOf(x, Array.from({ length: 25 }, (_, i) => m.e.pointAt(i / 24)), at), full = len(sub(m.e.startPoint, m.e.endPoint)) < 1e-6;
      const poly = clipAtAxis(q); if (poly.length < 3) continue;
      tools.push({ t: turned(x, (pen) => { let k = pen(poly[0]); for (const p of poly.slice(1)) k = k.lineTo(p); return k.close(); }, from, full ? TAU : angle), size: m.e.length * th });
    }
  }
  // where three inside corners come together, the block between the three wedges
  const corners = new Map<string, { p: V3; ns: V3[]; n: number }>();
  for (const m of meets) {
    if (isOpen[m.a.i] || isOpen[m.b.i] || m.angle < Math.PI + 1e-3 || m.e.geomType !== "LINE") continue;
    for (const p of [m.e.startPoint, m.e.endPoint]) {
      const k = p.map((x) => Math.round(x * 1e4)).join(","), c = corners.get(k) ?? { p, ns: [], n: 0 }; corners.set(k, c); c.n++;
      for (const n of [m.a.n, m.b.n]) if (!c.ns.some((x) => dot(x, n) > 1 - 1e-9)) c.ns.push(n);
    }
  }
  for (const c of corners.values()) {
    if (c.n < 3) continue; if (c.ns.length !== 3) throw new CantHollow("an inside corner of more than three faces");
    const [a, b, d] = c.ns, det = dot(a, cross(b, d)); if (Math.abs(det) < 1e-3) continue;
    const at = (x: number, y: number, z: number): V3 => add(c.p, scale(add(add(scale(cross(b, d), -x * th), scale(cross(d, a), -y * th)), scale(cross(a, b), -z * th)), 1 / det));
    // (a little way into the wedges and slabs round it too, which stand square to their faces and edges: where the faces lean away from
    // one another that's further back than their own planes, or a crack is left on up from the corner)
    const back = (k: V3, i: V3, j: V3) => { const u = dot(k, i), v = dot(k, j); return -0.1 + Math.min(0, u, v, (u + v) / Math.max(0.1, 1 + dot(i, j))); }, o = back(a, b, d), q = back(b, a, d), w = back(d, a, b);
    const P = [at(o, q, w), at(1, q, w), at(1, 1, w), at(o, 1, w), at(o, q, 1), at(1, q, 1), at(1, 1, 1), at(o, 1, 1)], mid = scale(add(P[0], P[6]), 0.5);
    tools.push({ t: K.polyhedron([[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]].map((q) => q.map((i) => P[i])), (q) => sub(scale(q.reduce((x, y) => add(x, y), [0, 0, 0] as V3), 1 / q.length), mid)), size: th * th });
  }
  // the biggest first: most of the rest then has little left to cut
  tools.sort((p, q) => q.size - p.size);
  let cavity = s.clone() as Shape;
  for (const { t } of tools) { cavity = cavity.cut(t); if (!cavity.solids().length) throw new CantHollow("nothing left to hollow"); }
  const res = s.cut(cavity); return K.unify(res) ?? res;
}
