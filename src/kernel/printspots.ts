// What a printer would have trouble with on a part as it stands: what hangs in the air, and what's too small to come out.
// Read off the kernel's own faces, so the numbers are the part's (a shelf 33 mm out says 33), and with a fix for each
// where there's one that can be made on the spot. The Print check (src/print/check.ts) puts these beside what it reads
// off the triangles, and asks again with the part turned (`printSpots` on turned copies) to say which way up is better.
//
// How a face that looks down is judged: from points all over it, along the face in every direction, to where it ends —
// at a wall it hangs from, or in the open. A direction in which it ends at a wall both ways everywhere is a bridge, and
// its length the longest way across in the best such direction, as a slicer picks it. Otherwise it's a ledge, and it
// reaches as far as its farthest point is from the nearest wall. With no wall at all it starts in mid-air.
import { K, type Edge, type Face, type Shape, type Topo } from "./geom";
import type { EdgeRef, FaceRef, Vec3 } from "../core/types";
import { add, cross, dot, len, norm, scale, sub } from "../core/vec";
import { Skin } from "./verify";

/** something a printer would have trouble with, and how to fix it */
export interface PrintIssue {
  /**
   * hole: a sideways hole with a round top · ledge: hangs from a wall · bridge: walls at both ends · ceiling: no wall at
   * all · curved: a round underside · roundEdge: rounds along the bottom · foot: a square bottom edge (nice to bevel) ·
   * pin: a thin round post · tiny: a hole small enough to close up
   */
  kind: "hole" | "ledge" | "bridge" | "ceiling" | "curved" | "roundEdge" | "foot" | "pin" | "tiny";
  body: string;
  faces: number[];
  point: Vec3;
  /** hole Ø or pin Ø, how far a ledge reaches, a bridge's span, the size across for a ceiling; the bevel for a foot */
  size: number;
  /** a pin's length; how far a ledge or a bridge runs the other way */
  along?: number;
  area: number;
  /** its underside slopes: degrees from upright (90 is flat) */
  lean?: number;
  fix?: { kind: "teardrop"; face: FaceRef } | { kind: "fill"; edges: EdgeRef[]; distance: number } | { kind: "foot"; face: FaceRef; distance: number } | { kind: "orient" }
    | { kind: "pillar"; face: FaceRef; size: number; at: Vec3[] } | { kind: "rib"; face: FaceRef; size: number; at: Vec3[]; along: Vec3 } | { kind: "slope"; face: FaceRef }
    /** rounds that come from fillet steps: chamfer the ones facing down instead */
    | { kind: "chamferRounds" };
}

export interface SpotOptions {
  /** the steepest overhang the printer manages, degrees from upright */
  maxAngle: number;
  /** the longest bridge that needs no help, mm */
  bridge?: number;
  /** a line's width, mm: what a pin or a hole is measured by */
  line?: number;
  /** where the bed is (else the lowest point of the bodies given) */
  bed?: number;
}

export interface Cylinder { axis: Vec3; origin: Vec3; radius: number; axialMin: number; axialMax: number }
/** what the engine lends: its own readings of a face */
export interface Reading {
  bbox(s: Topo): [Vec3, Vec3];
  normal(f: Face, at?: Vec3): Vec3;
  cylinder(f: Face): Cylinder;
  internal(f: Face): boolean;
}

/** a body this close above another rests on it, mm */
const REST = 0.05;
/** a face that looks down less squarely than this slopes (85° from upright): its lower edge holds it, where there's anything below that */
const SLOPES = Math.sin((85 * Math.PI) / 180);

/** a face's outline in its own plane: straight runs, each with the edge it's of */
interface Run { ax: number; ay: number; bx: number; by: number; e: number }
/** how many runs an edge is cut into: a circle's within two thousandths of it */
function steps(e: Edge): number {
  if (e.geomType === "LINE") return 1;
  const c = e.circle(); if (!c) return 72;
  return Math.max(8, Math.min(400, Math.ceil(e.length / c.radius / (2 * Math.acos(1 - Math.min(0.5, 0.002 / c.radius))))));
}

export function printSpots(bodies: [string, Shape][], o: SpotOptions, R: Reading): PrintIssue[] {
  const out: PrintIssue[] = [], bridge = o.bridge ?? 10, line = o.line ?? 0.45;
  // (a broken body is skipped: one bad body shouldn't stop the check for the rest)
  const sound = bodies.filter(([, s]) => { try { return R.bbox(s).flat().every(Number.isFinite) && (s.hasMaterial ? s.hasMaterial() : s.volume() > 0); } catch { return false; } });
  if (!sound.length) return out;
  const bed = o.bed ?? Math.min(...sound.map(([, s]) => R.bbox(s)[0][2])), sinMax = Math.sin((o.maxAngle * Math.PI) / 180);
  const area = (f: Face) => { try { return f.area(); } catch { return 0; } };
  const dist = (a: Topo, b: Topo) => K.closest(a, b)?.d ?? Infinity;
  // a body that stands on another is held up by it, there: is there anything right under a point?
  const skins = new Map<string, Skin>(), boxes = new Map(sound.map(([id, s]) => [id, R.bbox(s)] as const));
  const skin = (id: string, s: Shape) => { let k = skins.get(id); if (!k) skins.set(id, (k = new Skin(s.displayMesh({ tolerance: 0.02, angularTolerance: 0.2 })))); return k; };
  const touched = (id: string, f: Face, bb: [Vec3, Vec3]) => sound.filter(([j, s]) => { const b = boxes.get(j)!; return j !== id && [0, 1, 2].every((k) => b[0][k] < bb[1][k] + REST && b[1][k] > bb[0][k] - REST) && dist(f, s) < REST; });
  const heldBy = (id: string, f: Face, bb: [Vec3, Vec3]): ((p: Vec3) => boolean) | undefined => {
    const on = touched(id, f, bb).map(([j, s]) => skin(j, s));
    return on.length ? (p) => on.some((k) => k.inside(p[0], p[1], p[2] - 1.2 * REST)) : undefined;
  };
  /** the flat tops of other bodies that a flat underside lies on */
  const tops = (id: string, f: Face, n: Vec3, bb: [Vec3, Vec3]): Face[] => {
    const p = f.edges[0]?.startPoint; if (!p) return [];
    return touched(id, f, bb).flatMap(([, s]) => s.faces.filter((g) => { if (g.geomType !== "PLANE" || !g.edges.length) return false; const q = g.edges[0].startPoint; return Math.abs(dot(sub(q, p), n)) < REST && dot(R.normal(g, g.center), n) < -0.9999; }));
  };
  for (const [id, shape] of sound) {
    const faces = shape.faces;
    // which faces meet along each edge
    const around = new Map<number, { e: Edge; faces: number[] }[]>();
    const rec = (e: Edge) => { const h = e.hashCode, l = around.get(h) ?? []; let r = l.find((x) => x.e.isSame(e)); if (!r) { r = { e, faces: [] }; l.push(r); around.set(h, l); } return r; };
    faces.forEach((f, i) => { for (const e of f.edges) { const r = rec(e); if (!r.faces.includes(i)) r.faces.push(i); } });
    const other = (e: Edge, i: number) => rec(e).faces.find((j) => j !== i);
    let foot: { i: number; a: number } | null = null;
    const curved: number[] = [], rounded: number[] = [];
    let curvedArea = 0, roundedArea = 0;
    faces.forEach((f, i) => {
      const bb = R.bbox(f), above = bb[0][2] - bed > 0.05, t = f.geomType, c = f.center;
      if (t === "PLANE") {
        const n = R.normal(f, c);
        if (n[2] < -0.985 && !above) { const a = area(f); if (!foot || a > foot.a) foot = { i, a }; return; }
        // (one that slopes may start at the bed and still lean out too far)
        if (!(-n[2] > sinMax + 1e-6) || !(above || (-n[2] < SLOPES && bb[1][2] - bed > 0.05))) return;
        const a = area(f); if (a < 1) return;
        const flat = hang(f, i, faces, n, other, R, bed, tops(id, f, n, bb)); if (!flat) return;
        const lean = Math.round((Math.asin(Math.min(1, -n[2])) * 180) / Math.PI);
        // no wall anywhere round it: it starts in the air
        if (!flat.walls.length && !flat.resting) {
          // (narrow enough to print by itself: a rim or a sliver a line or two wide)
          const p = flat.inside();
          if (flat.width < 1.3 * line) return;
          out.push({ kind: "ceiling", body: id, faces: [i], point: p ?? c, size: flat.across, area: a, lean, fix: p && -n[2] > 0.9 ? { kind: "slope", face: { body: id, p, n } } : { kind: "orient" } });
          return;
        }
        const b = flat.bridge();
        if (b) {
          if (b.span <= bridge) return;
          // walls under it, thin enough to snap off after: as many as leave no stretch too long to bridge
          const w = 2 * line, k = Math.max(1, Math.ceil((b.span - bridge) / (bridge + w))), at: Vec3[] = [];
          for (let m = 1; m <= k; m++) at.push(b.at(m / (k + 1)));
          out.push({ kind: "bridge", body: id, faces: [i], point: b.at(0.5), size: b.span, along: b.along, area: a, lean, fix: -n[2] > 0.985 ? { kind: "rib", face: { body: id, p: b.at(0.5), n }, size: +w.toFixed(2), at, along: b.side } : { kind: "orient" } });
          return;
        }
        const r = flat.reach();
        if (r.reach <= 2 * line) return; // a lip two lines out prints by itself
        // the fill in the corner below goes no further than the nearest of its far edges (a square cap on a round stem
        // reaches furthest at its corners), and stops a hair short: one the whole width of the face would swallow it
        const L = Math.max(0.5, Math.floor((Math.min(r.reach, r.side) - 0.1) * 10) / 10);
        // (the corners left of a square cap that's been filled underneath: the fill's edge all but touches the sides, and only a slope gets into them)
        const p = L < 0.4 * r.reach && -n[2] > 0.9 ? flat.inside() : null;
        const fix: PrintIssue["fix"] = p ? { kind: "slope", face: { body: id, p, n } } : flat.walls.length ? { kind: "fill", edges: flat.walls.map((e) => ({ body: id, p: e.pointAt(0.5) })), distance: L } : { kind: "orient" };
        out.push({ kind: "ledge", body: id, faces: [i], point: r.point, size: r.reach, along: flat.across, area: a, lean, fix });
        return;
      }
      if (t === "CYLINDRE") {
        const cyl = R.cylinder(f), a = norm(cyl.axis), r = cyl.radius, inner = R.internal(f);
        const mid = add(cyl.origin, scale(a, (cyl.axialMin + cyl.axialMax) / 2)), long = cyl.axialMax - cyl.axialMin;
        // most of the way round (one face or two halves): a hole or a post of its own, not a rounded corner
        const round = area(f) > 0.45 * 2 * Math.PI * r * long;
        if (round && inner && 2 * r < 2 && long > 0.4) out.push({ kind: "tiny", body: id, faces: [i], point: mid, size: 2 * r, along: long, area: area(f) });
        if (round && !inner && 2 * r < 4 * line && long > 2 * r) out.push({ kind: "pin", body: id, faces: [i], point: mid, size: 2 * r, along: long, area: area(f) });
        if (Math.abs(a[2]) > 0.26) return; // upright, or near enough
        if (inner) {
          // a sideways hole whose top is still round (not given a roof yet)
          if (r < 1 || bb[1][2] < mid[2] + 0.9 * r) return;
          const up = norm(sub([0, 0, 1], scale(a, a[2]))), across = cross(a, up);
          // a rounded inside corner, not a hole: it ends at the top, along the ceiling it runs into
          if (f.edges.some((e) => {
            if (e.degenerated) return false;
            const q = [0.1, 0.5, 0.9].map((t) => sub(e.pointAt(t), mid)), l = sub(q[2], q[0]);
            if (!q.every((d) => Math.abs(Math.atan2(dot(d, across), dot(d, up))) < 0.46) || Math.abs(dot(l, a)) < 0.9 * len(l)) return false;
            const j = other(e, i), g = j == null ? null : faces[j];
            if (!g) return false;
            if (g.geomType !== "CYLINDRE" || !R.internal(g)) return true;
            const o = R.cylinder(g), d = sub(o.origin, mid);
            return Math.abs(o.radius - r) > 0.01 * r || len(sub(d, scale(a, dot(d, a)))) > 0.01 * r;   // (the hole's other half)
          })) return;
          out.push({ kind: "hole", body: id, faces: [i], point: add(mid, scale(up, r)), size: 2 * r, along: long, area: area(f) / 2, fix: { kind: "teardrop", face: { body: id, p: add(mid, scale(up, r)) } } });
          return;
        }
        // round outside, lying on its side: only the part of it that faces down overhangs (a round along a top edge
        // faces up and sideways, and is fine)
        let down = 0; const held = heldBy(id, f, bb);
        try { for (let k = 0; k <= 8; k++) { const q = f.pointOnSurface(k / 8, 0.5); if (-R.normal(f, q)[2] > sinMax + 1e-6 && !held?.(q)) down++; } } catch { down = 1; }
        if (!down) return;
        const share = Math.max(0.15, down / 9);
        // along the bottom (a fillet on an edge on the bed, a rod lying down): its lower half flares out from the bed
        if (bb[0][2] - bed < r + 0.05 && r <= 6) { rounded.push(i); roundedArea += area(f) * share; }
        else { curved.push(i); curvedArea += area(f) * share; }
        return;
      }
      // anything else curved (a ball, a cone, a dome, a swept face): the share of it that faces down past the limit,
      // looked at across the face — its middle alone says nothing of a ball
      if (bb[1][2] - bed <= 0.05) return;
      let down = 0, seen = 0; const held = heldBy(id, f, bb);
      const ts = [0.1, 0.3, 0.5, 0.7, 0.9];
      for (const u of ts) for (const v of ts) {
        try { const q = f.pointOnSurface(u, v); if (!q.every(Number.isFinite)) continue; const n = R.normal(f, q); seen++; if (-n[2] > sinMax + 1e-6 && !held?.(q)) down++; } catch { /* */ }
      }
      if (!seen) { try { if (above && -R.normal(f, c)[2] > sinMax + 1e-6) { curved.push(i); curvedArea += area(f); } } catch { /* */ } return; }
      // (one sample in twenty-five is a sliver at the limit: a cone at 45° on a printer that manages 45°)
      if (down >= 2) { curved.push(i); curvedArea += area(f) * (down / seen); }
    });
    if (rounded.length) out.push({ kind: "roundEdge", body: id, faces: rounded, point: faces[rounded[0]].center, size: 0, area: roundedArea, fix: { kind: "chamferRounds" } });
    if (curved.length) out.push({ kind: "curved", body: id, faces: curved, point: faces[curved[0]].center, size: 0, area: curvedArea, fix: { kind: "orient" } });
    const ft = foot as { i: number; a: number } | null;
    if (ft && ft.a > 20) {
      // already bevelled along the bottom? (the faces round it lean outwards-down)
      const bf = faces[ft.i];
      const bevelled = bf.edges.every((e) => { const j = other(e, ft.i); if (j == null) return false; try { const n = R.normal(faces[j], e.pointAt(0.5)); return n[2] < -0.3 && n[2] > -0.95; } catch { return false; } });
      if (!bevelled) { const c = bf.center; out.push({ kind: "foot", body: id, faces: [ft.i], point: c, size: 0.4, area: ft.a, fix: { kind: "foot", face: { body: id, p: c, n: [0, 0, -1] }, distance: 0.4 } }); }
    }
  }
  return out;
}

/** a flat face that looks down, laid out in its own plane: what of its outline is walls it hangs from, and how far it is
 *  from anywhere on it to them. `tops`: other bodies' flat tops it lies on. Null when none of it hangs. */
function hang(f: Face, i: number, faces: Face[], n: Vec3, other: (e: Edge, i: number) => number | undefined, R: Reading, bed: number, tops: Face[] = []) {
  const edges = f.edges.filter((e) => !e.degenerated); if (!edges.length) return null;
  const o = edges[0].startPoint, u = norm(Math.abs(n[2]) < 0.9 ? cross(n, [0, 0, 1]) : cross(n, [0, 1, 0])), v = cross(n, u);
  const flat = (p: Vec3): [number, number] => { const d = sub(p, o); return [dot(d, u), dot(d, v)]; }, back = (x: number, y: number): Vec3 => add(o, add(scale(u, x), scale(v, y)));
  const drawn = (es: Edge[]): Run[] => es.flatMap((e, k) => {
    const m = steps(e), l: Run[] = []; let q = flat(e.pointAt(0));
    for (let s = 1; s <= m; s++) { const w = flat(e.pointAt(s / m)); l.push({ ax: q[0], ay: q[1], bx: w[0], by: w[1], e: k }); q = w; }
    return l;
  });
  const runs = drawn(edges), rest = tops.map((t) => drawn(t.edges.filter((e) => !e.degenerated)));
  // on the face, or not: by crossings (a hair off the point: where a curve's two ends meet they differ in the last digit,
  // and a line straight through there crossed twice or not at all)
  const within = (l: Run[], x: number, y0: number) => { const y = y0 + size * 1.7e-9; let c = false; for (const r of l) if (r.ay > y !== r.by > y && x < r.ax + ((y - r.ay) / (r.by - r.ay)) * (r.bx - r.ax)) c = !c; return c; };
  const on = (x: number, y: number) => within(runs, x, y);
  const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  for (const r of runs) { lo[0] = Math.min(lo[0], r.ax, r.bx); hi[0] = Math.max(hi[0], r.ax, r.bx); lo[1] = Math.min(lo[1], r.ay, r.by); hi[1] = Math.max(hi[1], r.ay, r.by); }
  const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1]), eps = size * 1e-6;
  // the walls it hangs from: steep faces that go down from its edge, on the side away from the face
  const isWall = edges.map((e, k) => {
    const j = other(e, i); if (j == null) return false;
    const rs = runs.filter((r) => r.e === k), r = rs[rs.length >> 1], mx = (r.ax + r.bx) / 2, my = (r.ay + r.by) / 2, l = Math.hypot(r.bx - r.ax, r.by - r.ay) || 1;
    let ng: Vec3; try { ng = R.normal(faces[j], e.pointAt((rs.length >> 1) / rs.length + 0.5 / rs.length)); } catch { return false; }
    if (-n[2] < SLOPES) {
      // a slope stands on its lower edge, when that's on the bed or what's beyond it goes on down
      const z = [0, 0.5, 1].map((t) => e.pointAt(t)[2]), low = Math.min(...z), rise = back(mx, my)[2], h = size * 1e-3, sx = -(r.by - r.ay) / l, sy = (r.bx - r.ax) / l, s = on(mx + h * sx, my + h * sy) ? 1 : -1;
      if (back(mx + s * h * sx, my + s * h * sy)[2] > rise + 0.05 * h) return Math.max(...z) < bed + 0.05 || R.bbox(faces[j])[0][2] < low - 0.05;
    }
    // (a rounded or bevelled inside corner: it runs on from the face, and down to the wall)
    if (ng[2] <= -0.6) return R.bbox(faces[j])[0][2] < Math.min(...[0, 0.5, 1].map((t) => e.pointAt(t)[2])) - 0.05;
    if (ng[2] >= 0.6) return false;
    const h = Math.max(size * 1e-4, Math.min(0.05, l * 0.05)), sx = -(r.by - r.ay) / l, sy = (r.bx - r.ax) / l, s = on(mx + h * sx, my + h * sy) ? 1 : -1;
    // (a wall's outward side faces across the overhang)
    return dot(ng, add(scale(u, s * sx), scale(v, s * sy))) > 0.2;
  });
  const walls = edges.filter((_, k) => isWall[k]);
  // points to ask from: a grid over the face, and just inside its corners, where a ledge reaches furthest
  const all: [number, number][] = [];
  const N = 15; for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) { const x = lo[0] + ((a + 0.5) / N) * (hi[0] - lo[0]), y = lo[1] + ((b + 0.5) / N) * (hi[1] - lo[1]); if (on(x, y)) all.push([x, y]); }
  // (what another body holds up doesn't hang: from there on it's as good as a wall)
  const under = (x: number, y: number) => rest.some((l) => within(l, x, y)), pts = all.filter(([x, y]) => !under(x, y)), resting = pts.length < all.length;
  if (resting && !pts.length) return null;
  const apart = (r: Run, x: number, y: number) => { const ex = r.bx - r.ax, ey = r.by - r.ay, q = Math.max(0, Math.min(1, ((x - r.ax) * ex + (y - r.ay) * ey) / (ex * ex + ey * ey || 1))); return Math.hypot(x - r.ax - q * ex, y - r.ay - q * ey); };
  /** how far a point is from the nearest place another body holds the face */
  const toRest = (x: number, y: number) => { let d = Infinity; for (const l of rest) for (const r of l) d = Math.min(d, apart(r, x, y)); return d; };
  /** from a point, along a direction, to where the face ends: how far, and on which run */
  const cast = (x: number, y: number, dx: number, dy: number): { t: number; wall: boolean } => {
    let t = Infinity, wall = false;
    for (const r of runs) {
      const ex = r.bx - r.ax, ey = r.by - r.ay, d = dx * ey - dy * ex; if (Math.abs(d) < 1e-14) continue;
      const qx = r.ax - x, qy = r.ay - y, s = (qx * ey - qy * ex) / d, w = (qx * dy - qy * dx) / d;
      if (s > eps && w >= -1e-9 && w <= 1 + 1e-9 && s < t) { t = s; wall = isWall[r.e]; }
    }
    // (or to where another body starts to hold it)
    for (const l of rest) for (const r of l) {
      const ex = r.bx - r.ax, ey = r.by - r.ay, d = dx * ey - dy * ex; if (Math.abs(d) < 1e-14) continue;
      const qx = r.ax - x, qy = r.ay - y, s = (qx * ey - qy * ex) / d, w = (qx * dy - qy * dx) / d;
      if (s > eps && w >= -1e-9 && w <= 1 + 1e-9 && s < t) { t = s; wall = true; }
    }
    return { t, wall };
  };
  /** how far a point is from the nearest run of some of the edges */
  const near = (x: number, y: number, which: (k: number) => boolean) => {
    let best = Infinity;
    for (const r of runs) if (which(r.e)) best = Math.min(best, apart(r, x, y));
    return best;
  };
  const perim = runs.reduce((s, r) => s + Math.hypot(r.bx - r.ax, r.by - r.ay), 0);
  let ar = 0; try { ar = f.area(); } catch { /* */ }
  return {
    walls,
    /** part of it rests on another body */
    resting,
    /** about how wide it is where it's narrow (twice its area over its outline: right for a strip or a ring) */
    width: perim > 0 ? (2 * ar) / perim : 0,
    /** its longer side */
    across: Math.max(hi[0] - lo[0], hi[1] - lo[1]),
    /** a point well inside it */
    inside(): Vec3 | null { let best = -1, p: [number, number] | null = null; for (const q of pts) { const d = near(q[0], q[1], () => true); if (d > best) { best = d; p = q; } } return p ? back(p[0], p[1]) : null; },
    /** walls at both ends all along: how long, in the direction that's shortest; null when part of it hangs free every way */
    bridge(): { span: number; along: number; side: Vec3; at(k: number): Vec3 } | null {
      // every fifteen degrees, and square to each straight wall, where the shortest ways across are
      const dirs: number[] = []; for (let k = 0; k < 12; k++) dirs.push((k * Math.PI) / 12);
      for (const r of runs) if (isWall[r.e] && Math.hypot(r.bx - r.ax, r.by - r.ay) > size * 0.02) { const g = (Math.atan2(r.by - r.ay, r.bx - r.ax) + Math.PI / 2 + 2 * Math.PI) % Math.PI; if (dirs.length < 40 && !dirs.some((d) => Math.abs(Math.sin(d - g)) < 1e-3)) dirs.push(g); }
      let best: { span: number; g: number; x: number; y: number; back: number } | null = null;
      for (const g of dirs) {
        const dx = Math.cos(g), dy = Math.sin(g); let span = 0, at: [number, number, number] | null = null, free = 0;
        for (const [x, y] of pts) {
          const p = cast(x, y, dx, dy), q = cast(x, y, -dx, -dy);
          if (!p.wall || !q.wall) { free++; continue; }
          if (p.t + q.t > span) { span = p.t + q.t; at = [x, y, q.t]; }
        }
        // (a corner of it a line or two wide may stick out past the walls: a hundredth of the points)
        if (at && free <= pts.length * 0.01 && (!best || span < best.span - eps)) best = { span, g, x: at[0], y: at[1], back: at[2] };
      }
      if (!best) return null;
      const { g, span } = best, dx = Math.cos(g), dy = Math.sin(g);
      // the middle of its width, so what goes under it sits in the middle
      const s = pts.map(([x, y]) => -x * dy + y * dx), mid = (Math.min(...s) + Math.max(...s)) / 2, x0 = best.x - best.back * dx, y0 = best.y - best.back * dy, off = mid - (-x0 * dy + y0 * dx);
      return { span, along: Math.max(...s) - Math.min(...s), side: add(scale(u, -dy), scale(v, dx)), at: (k) => back(x0 - off * dy + k * span * dx, y0 + off * dx + k * span * dy) };
    },
    /** how far its farthest point is from the nearest wall, and how far the nearest of its far sides is */
    reach(): { reach: number; side: number; point: Vec3 } {
      const wall = (k: number) => isWall[k]; let reach = 0, p: [number, number] = pts[0] ?? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2], far = 0;
      const hold = (x: number, y: number) => Math.min(near(x, y, wall), toRest(x, y));
      for (const r of runs) for (const [x, y] of [[r.ax, r.ay], [(r.ax + r.bx) / 2, (r.ay + r.by) / 2]]) if (!resting || !under(x, y)) reach = Math.max(reach, hold(x, y));
      // (the pin goes in the middle of what hangs, not out on its rim)
      for (const q of pts) { const d = Math.min(hold(q[0], q[1]), 1.5 * near(q[0], q[1], (k) => !isWall[k])); if (d > far) { far = d; p = q; } }
      let side = reach;
      edges.forEach((_, k) => {
        if (isWall[k]) return;
        const d = Math.min(...runs.filter((r) => r.e === k).flatMap((r) => [near(r.ax, r.ay, wall), near(r.bx, r.by, wall), near((r.ax + r.bx) / 2, (r.ay + r.by) / 2, wall)]));
        if (d > 0.05) side = Math.min(side, d);
      });
      return { reach, side, point: back(p[0], p[1]) };
    },
  };
}
