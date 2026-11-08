// Bridge between DadCAD sketches and FreeCAD's planegcs constraint solver (WASM).
import { GcsWrapper, init_planegcs_module, SolveStatus, Algorithm } from "@salusoft89/planegcs";
import type { SketchPrimitive } from "@salusoft89/planegcs";
import { evaluate, type EvalCtx } from "./expr";
import type { SketchFeature, SkConstraint, SkEntity, SkPoint, V2 } from "./types";
import { splineAt, splineBeziers, splineNearest, type Bez } from "./spline";

let gcs: GcsWrapper | null = null;
let initPromise: Promise<void> | null = null;

export function initSolver(locate: string): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      const mod = await init_planegcs_module({ locateFile: () => locate });
      gcs = new GcsWrapper(new mod.GcsSystem());
    })();
  }
  return initPromise;
}
export const solverReady = () => gcs != null;

export interface SolveResult { ok: boolean; conflicting: string[]; redundant: string[]; error?: string }

export interface DragTarget { point: string; x: number; y: number }

/** Built-in sketch geometry: origin + axes, always present and fixed. */
export const ORIGIN = "o", AX_X = "axX", AX_Y = "axY", AXP_X = "oX", AXP_Y = "oY";

export function ensureSystemGeometry(sk: SketchFeature) {
  const need: SkPoint[] = [
    { id: ORIGIN, x: 0, y: 0, fixed: true }, { id: AXP_X, x: 1, y: 0, fixed: true }, { id: AXP_Y, x: 0, y: 1, fixed: true },
  ];
  for (const p of need) if (!sk.points.find((q) => q.id === p.id)) sk.points.unshift(p);
  if (!sk.entities.find((e) => e.id === AX_X)) sk.entities.unshift({ id: AX_X, kind: "line", p1: ORIGIN, p2: AXP_X, construction: true });
  if (!sk.entities.find((e) => e.id === AX_Y)) sk.entities.unshift({ id: AX_Y, kind: "line", p1: ORIGIN, p2: AXP_Y, construction: true });
}
export const isSystem = (id: string) => id === ORIGIN || id === AX_X || id === AX_Y || id === AXP_X || id === AXP_Y;

function constraintPrims(c: SkConstraint, ent: Map<string, SkEntity>, val: number | undefined, pts: Map<string, SkPoint>): SketchPrimitive[] {
  const id = c.id;
  const [a, b, d] = c.refs;
  const ea = ent.get(a), eb = ent.get(b);
  // splines follow their points; the solver has no equations for the curve itself
  if (c.refs.some((r) => ent.get(r)?.kind === "spline")) return [];
  const isPt = (x: string) => pts.has(x);
  const ends = (e?: SkEntity): [string, string] | null => (e && e.kind === "line" ? [e.p1, e.p2] : null);
  const center = (e?: SkEntity) => (e && (e.kind === "circle" || e.kind === "arc") ? e.c : null);
  const P = (t: SketchPrimitive) => t;
  switch (c.type) {
    case "coincident":
      return [P({ id, type: "p2p_coincident", p1_id: a, p2_id: b } as any)];
    case "concentric": {
      const c1 = center(ea) ?? a, c2 = center(eb) ?? b;
      return [P({ id, type: "p2p_coincident", p1_id: c1, p2_id: c2 } as any)];
    }
    case "horizontal":
      if (ea?.kind === "line") return [P({ id, type: "horizontal_l", l_id: a } as any)];
      return [P({ id, type: "horizontal_pp", p1_id: a, p2_id: b } as any)];
    case "vertical":
      if (ea?.kind === "line") return [P({ id, type: "vertical_l", l_id: a } as any)];
      return [P({ id, type: "vertical_pp", p1_id: a, p2_id: b } as any)];
    case "parallel":
      return [P({ id, type: "parallel", l1_id: a, l2_id: b } as any)];
    case "perpendicular":
      return [P({ id, type: "perpendicular_ll", l1_id: a, l2_id: b } as any)];
    case "equal": {
      if (ea?.kind === "line" && eb?.kind === "line") return [P({ id, type: "equal_length", l1_id: a, l2_id: b } as any)];
      const k = (e?: SkEntity) => (e?.kind === "arc" ? "a" : "c");
      const ka = k(ea), kb = k(eb);
      if (ka === "c" && kb === "c") return [P({ id, type: "equal_radius_cc", c1_id: a, c2_id: b } as any)];
      if (ka === "a" && kb === "a") return [P({ id, type: "equal_radius_aa", a1_id: a, a2_id: b } as any)];
      return [P({ id, type: "equal_radius_ca", c1_id: ka === "c" ? a : b, a2_id: ka === "c" ? b : a } as any)];
    }
    case "tangent": {
      // curves that share an end point: endpoint tangency (FreeCAD style) — no redundant equations
      const shared = sharedEnd(ea, eb);
      if (shared && ea && eb && ea.kind !== "point" && eb.kind !== "point") {
        const ang = tangentAngleAt(ea, eb, shared, pts);
        if (ang != null) return [P({ id, type: "angle_via_point", crv1_id: a, crv2_id: b, p_id: shared, angle: ang } as any)];
      }
      let [x, y] = [ea, eb];
      if (y?.kind === "line") [x, y] = [y, x];
      if (!x || !y) return [];
      if (x.kind === "line" && y.kind === "circle") return [P({ id, type: "tangent_lc", l_id: x.id, c_id: y.id } as any)];
      if (x.kind === "line" && y.kind === "arc") return [P({ id, type: "tangent_la", l_id: x.id, a_id: y.id } as any)];
      if (x.kind === "circle" && y.kind === "circle") return [P({ id, type: "tangent_cc", c1_id: x.id, c2_id: y.id } as any)];
      if (x.kind === "arc" && y.kind === "arc") return [P({ id, type: "tangent_aa", a1_id: x.id, a2_id: y.id } as any)];
      if (x.kind === "circle" && y.kind === "arc") return [P({ id, type: "tangent_ca", c_id: x.id, a_id: y.id } as any)];
      if (x.kind === "arc" && y.kind === "circle") return [P({ id, type: "tangent_ca", c_id: y.id, a_id: x.id } as any)];
      return [];
    }
    case "fix": {
      const p = pts.get(a); const at = c.at ?? (p ? [p.x, p.y] : [0, 0]);
      return [
        P({ id: id + "#x", type: "coordinate_x", p_id: a, x: at[0] } as any),
        P({ id: id + "#y", type: "coordinate_y", p_id: a, y: at[1] } as any),
      ];
    }
    case "midpoint":
      return [
        P({ id: id + "#a", type: "point_on_line_pl", p_id: a, l_id: b } as any),
        P({ id: id + "#b", type: "point_on_perp_bisector_pl", p_id: a, l_id: b } as any),
      ];
    case "onEntity":
      if (eb?.kind === "line") return [P({ id, type: "point_on_line_pl", p_id: a, l_id: b } as any)];
      if (eb?.kind === "circle") return [P({ id, type: "point_on_circle", p_id: a, c_id: b } as any)];
      if (eb?.kind === "arc") return [P({ id, type: "point_on_arc", p_id: a, a_id: b } as any)];
      return [];
    case "symmetric":
      if (isPt(d)) return [P({ id, type: "p2p_symmetric_ppp", p1_id: a, p2_id: b, p_id: d } as any)];
      return [P({ id, type: "p2p_symmetric_ppl", p1_id: a, p2_id: b, l_id: d } as any)];
    case "distance": {
      if (val == null) return [];
      const la = ends(ea);
      if (la && !b) return [P({ id, type: "p2p_distance", p1_id: la[0], p2_id: la[1], distance: val } as any)];
      if (isPt(a) && isPt(b)) return [P({ id, type: "p2p_distance", p1_id: a, p2_id: b, distance: val } as any)];
      if (isPt(a) && eb?.kind === "line") return [P({ id, type: "p2l_distance", p_id: a, l_id: b, distance: val } as any)];
      if (isPt(b) && ea?.kind === "line") return [P({ id, type: "p2l_distance", p_id: b, l_id: a, distance: val } as any)];
      if (la && eb?.kind === "line") return [P({ id, type: "p2l_distance", p_id: la[0], l_id: b, distance: val } as any)];
      if (isPt(a) && (eb?.kind === "circle" || eb?.kind === "arc")) return [P({ id, type: "p2p_distance", p1_id: a, p2_id: eb.c, distance: val } as any)];
      const ca = center(ea), cb = center(eb);
      if (ca && cb) return [P({ id, type: "p2p_distance", p1_id: ca, p2_id: cb, distance: val } as any)];
      return [];
    }
    case "hdistance":
    case "vdistance": {
      if (val == null) return [];
      const prop = c.type === "hdistance" ? "x" : "y";
      let p1 = a, p2 = b;
      const la = ends(ea);
      if (la) [p1, p2] = la;
      if (!isPt(p1) && center(ent.get(p1))) p1 = center(ent.get(p1))!;
      if (!isPt(p2) && center(ent.get(p2))) p2 = center(ent.get(p2))!;
      return [P({ id, type: "difference", param1: { o_id: p1, prop }, param2: { o_id: p2, prop }, difference: c.neg ? -val : val } as any)];
    }
    case "radius":
      if (ea?.kind === "circle") return [P({ id, type: "circle_radius", c_id: a, radius: val } as any)];
      if (ea?.kind === "arc") return [P({ id, type: "arc_radius", a_id: a, radius: val } as any)];
      return [];
    case "diameter":
      if (ea?.kind === "circle") return [P({ id, type: "circle_diameter", c_id: a, diameter: val } as any)];
      if (ea?.kind === "arc") return [P({ id, type: "arc_diameter", a_id: a, diameter: val } as any)];
      return [];
    case "angle":
      if (val == null) return [];
      return [P({ id, type: "l2l_angle_ll", l1_id: a, l2_id: b, angle: ((c.neg ? -1 : 1) * val * Math.PI) / 180 } as any)];
  }
  return [];
}

function endIds(e?: SkEntity): string[] { return !e ? [] : e.kind === "line" ? [e.p1, e.p2] : e.kind === "arc" ? [e.s, e.e] : []; }
function sharedEnd(a?: SkEntity, b?: SkEntity): string | null { const eb = endIds(b); return endIds(a).find((p) => eb.includes(p)) ?? null; }
/** 0 or π: whichever matches how the two curves currently meet at the shared point */
function tangentAngleAt(a: SkEntity, b: SkEntity, pid: string, pts: Map<string, SkPoint>): number | null {
  const dir = (e: SkEntity): [number, number] | null => {
    const P = pts.get(pid)!;
    if (e.kind === "line") { const p1 = pts.get(e.p1)!, p2 = pts.get(e.p2)!; return [p2.x - p1.x, p2.y - p1.y]; }
    if (e.kind === "arc") { const c = pts.get(e.c)!; return [-(P.y - c.y), P.x - c.x]; } // CCW tangent
    return null;
  };
  const u = dir(a), v = dir(b); if (!u || !v) return null;
  return u[0] * v[0] + u[1] * v[1] >= 0 ? 0 : Math.PI;
}

export function evalConstraintValue(c: SkConstraint, ctx: EvalCtx): number | undefined {
  if (!c.expr) return c.value;
  try { return evaluate(c.expr, { ...ctx, angle: c.type === "angle" }); } catch { return c.value; }
}

/** the solver's picture of a sketch: its points, curves and constraints (`keep`: only these loose points) */
function buildPrims(sk: SketchFeature, ctx: EvalCtx, keep?: Set<string>): SketchPrimitive[] {
  const pts = new Map(sk.points.map((p) => [p.id, p]));
  const ent = new Map(sk.entities.map((e) => [e.id, e]));
  const prims: SketchPrimitive[] = [];
  for (const p of sk.points) if (!keep || keep.has(p.id)) prims.push({ id: p.id, type: "point", x: p.x, y: p.y, fixed: !!p.fixed } as any);
  for (const e of sk.entities) {
    if (e.kind === "line") prims.push({ id: e.id, type: "line", p1_id: e.p1, p2_id: e.p2 } as any);
    else if (e.kind === "circle") {
      prims.push({ id: e.id, type: "circle", c_id: e.c, radius: e.r } as any);
      if (e.ref) prims.push({ id: e.id + "#ref", type: "circle_radius", c_id: e.id, radius: e.r } as any); // projected circles keep their size
    }
    else if (e.kind === "arc") {
      const c = pts.get(e.c)!, s = pts.get(e.s)!, en = pts.get(e.e)!;
      let a0 = Math.atan2(s.y - c.y, s.x - c.x), a1 = Math.atan2(en.y - c.y, en.x - c.x);
      while (a1 <= a0) a1 += 2 * Math.PI;
      prims.push({ id: e.id, type: "arc", c_id: e.c, radius: e.r, start_angle: a0, end_angle: a1, start_id: e.s, end_id: e.e } as any);
      prims.push({ id: e.id + "#rules", type: "arc_rules", a_id: e.id } as any);
    }
  }
  for (const c of sk.constraints) {
    const v = evalConstraintValue(c, ctx);
    if (v != null) c.value = v;
    for (const pr of constraintPrims(c, ent, v, pts)) prims.push(pr);
  }
  return prims;
}

/** Solve in place. Returns status; geometry is only updated when the solve succeeds. */
export function solveSketch(sk: SketchFeature, ctx: EvalCtx = {}, drag: DragTarget[] = []): SolveResult {
  if (!gcs) return { ok: false, conflicting: [], redundant: [], error: "solver not ready" };
  ensureSystemGeometry(sk);
  const pts = new Map(sk.points.map((p) => [p.id, p]));
  const ent = new Map(sk.entities.map((e) => [e.id, e]));
  const prims = buildPrims(sk, ctx);
  const dragPrims = (skip?: Set<string>) => drag.filter((d) => !skip?.has(d.point)).flatMap((d) => [
    { id: "drag#x" + d.point, type: "coordinate_x", p_id: d.point, x: d.x, temporary: true } as any,
    { id: "drag#y" + d.point, type: "coordinate_y", p_id: d.point, y: d.y, temporary: true } as any,
  ]);
  // points kept on a spline: the solver has no equations for the curve, so they follow it in a second pass
  const onSpline = sk.constraints.filter((c) => c.type === "onEntity" && ent.get(c.refs[1])?.kind === "spline" && pts.has(c.refs[0]));
  const first = run([...prims, ...dragPrims()]);
  if (!onSpline.length || !first.ok) return first;
  // where each sits on its curve now (moved along it, if it's the one being dragged), then held there
  const fix: SketchPrimitive[] = [], held = new Set<string>();
  for (const c of onSpline) {
    const e = ent.get(c.refs[1]) as Extract<SkEntity, { kind: "spline" }>, pid = c.refs[0];
    const bs = splineOf(e, pts); if (!bs) continue;
    const d = drag.find((x) => x.point === pid), p = pts.get(pid)!;
    const lo = e.range?.[0] ?? 0, hi = e.range?.[1] ?? 1;
    let t = d || c.along == null ? splineNearest(bs, d ? [d.x, d.y] : [p.x, p.y]).t : c.along;
    if (!e.closed) t = Math.max(Math.min(lo, hi), Math.min(Math.max(lo, hi), t));
    c.along = t;
    const at = splineAt(bs, t);
    held.add(pid);
    fix.push({ id: c.id + "#spx", type: "coordinate_x", p_id: pid, x: at[0], temporary: true } as any, { id: c.id + "#spy", type: "coordinate_y", p_id: pid, y: at[1], temporary: true } as any);
  }
  return run([...prims, ...dragPrims(held), ...fix]);

  function run(list: SketchPrimitive[]): SolveResult {
    const G = gcs!;
    try {
      G.clear_data();
      G.push_primitives_and_params(list);
      const st = G.solve(Algorithm.DogLeg);
      const ok = st === SolveStatus.Success || st === SolveStatus.Converged;
      const conflicting = G.has_gcs_conflicting_constraints() ? G.get_gcs_conflicting_constraints().map(baseId) : [];
      const redundant = G.has_gcs_redundant_constraints() ? G.get_gcs_redundant_constraints().map(baseId) : [];
      if (!ok) return { ok: false, conflicting, redundant };
      G.apply_solution();
      for (const pr of G.sketch_index.get_primitives() as any[]) {
        if (pr.type === "point") { const p = pts.get(pr.id); if (p && !p.fixed) { p.x = pr.x; p.y = pr.y; } }
        else if (pr.type === "circle" || pr.type === "arc") { const e = ent.get(pr.id) as any; if (e) e.r = pr.radius; }
      }
      return { ok: true, conflicting, redundant };
    } catch (err: any) {
      return { ok: false, conflicting: [], redundant: [], error: String(err?.message ?? err) };
    }
  }
}
/** a spline's curve (as Bézier spans) through where its points are now */
function splineOf(e: Extract<SkEntity, { kind: "spline" }>, pts: Map<string, SkPoint>): Bez[] | null {
  const ps = e.pts.map((id) => pts.get(id)); if (ps.some((p) => !p) || ps.length < 2) return null;
  return splineBeziers(ps.map((p) => [p!.x, p!.y] as V2), !!e.closed && ps.length >= 3);
}
const baseId = (s: string) => s.split("#")[0];

/**
 * How constrained a sketch is. `dof`: how many independent ways it can still move (the solver's count: 0 is fully
 * defined). `free`: which points can still move, and which circles can still change size — found by nudging each
 * one in turn (as a drag would) and seeing what the solver lets move, so it agrees exactly with what dragging does.
 * `redundant`: constraints that repeat what others already say. Leaves the sketch untouched.
 */
export interface Freedom { dof: number; free: Set<string>; redundant: string[] }
export function analyzeFreedom(sk: SketchFeature, ctx: EvalCtx = {}, budgetMs = 250): Freedom | null {
  const t0 = performance.now();
  if (!gcs) return null;
  ensureSystemGeometry(sk);
  // only points something uses: a spline's trimmed ends follow the curve on their own, so they count only when
  // something is constrained to them
  const used = new Set<string>();
  for (const e of sk.entities) {
    if (e.kind === "spline") e.pts.forEach((p) => used.add(p));
    else if (e.kind === "line") { used.add(e.p1); used.add(e.p2); }
    else if (e.kind === "circle") used.add(e.c);
    else if (e.kind === "arc") { used.add(e.c); used.add(e.s); used.add(e.e); }
    else used.add(e.p);
  }
  for (const c of sk.constraints) for (const r of c.refs) used.add(r);
  for (const p of sk.points) if (p.fixed) used.add(p.id);
  const base = buildPrims(sk, ctx, used);
  const g = gcs;
  const read = () => {
    const m = new Map<string, number[]>();
    for (const pr of g.sketch_index.get_primitives() as any[]) {
      if (pr.type === "point") m.set(pr.id, [pr.x, pr.y]);
      else if (pr.type === "circle" || pr.type === "arc") m.set(pr.id, [pr.radius]);
    }
    return m;
  };
  const run = (extra: SketchPrimitive[]) => {
    try {
      g.clear_data(); g.push_primitives_and_params([...base, ...extra]);
      const st = g.solve(Algorithm.DogLeg);
      if (st !== SolveStatus.Success && st !== SolveStatus.Converged) return null;
      g.apply_solution(); return read();
    } catch { return null; }
  };
  const ref = run([]);
  if (!ref) return null;
  const dof = Math.max(0, (g.gcs as any).dof?.() ?? 0);
  const redundant = g.has_gcs_redundant_constraints() ? [...new Set(g.get_gcs_redundant_constraints().map(baseId))] : [];
  const free = new Set<string>();
  if (dof > 0) {
    let lo = Infinity, hi = -Infinity;
    for (const p of sk.points) if (used.has(p.id) && !isSystem(p.id)) { lo = Math.min(lo, p.x, p.y); hi = Math.max(hi, p.x, p.y); }
    const h = Math.max(0.05, (isFinite(hi - lo) ? hi - lo : 10) * 0.01), tol = h * 0.02;
    const moved = (r: Map<string, number[]> | null) => {
      if (!r) return;
      for (const [id, v] of r) { const v0 = ref.get(id); if (v0 && Math.hypot(...v.map((x, i) => x - v0[i])) > tol) free.add(id); }
    };
    for (const p of sk.points) {
      if (!used.has(p.id) || p.fixed || isSystem(p.id) || free.has(p.id)) continue;
      // a huge sketch (an imported drawing, say): what isn't checked in time counts as free, rather than stall
      if (performance.now() - t0 > budgetMs) { free.add(p.id); continue; }
      const p0 = ref.get(p.id); if (!p0) continue;
      for (const [dx, dy] of [[h, 0], [0, h]]) {
        moved(run([
          { id: "probe#x", type: "coordinate_x", p_id: p.id, x: p0[0] + dx, temporary: true } as any,
          { id: "probe#y", type: "coordinate_y", p_id: p.id, y: p0[1] + dy, temporary: true } as any,
        ]));
        if (free.has(p.id)) break;
      }
    }
    for (const e of sk.entities) {
      if (e.kind !== "circle" || e.ref || free.has(e.id)) continue;
      if (performance.now() - t0 > budgetMs) { free.add(e.id); continue; }
      const r0 = ref.get(e.id)?.[0]; if (r0 == null) continue;
      moved(run([{ id: "probe#r", type: "circle_radius", c_id: e.id, radius: r0 + h, temporary: true } as any]));
    }
  }
  return { dof, free, redundant };
}

/**
 * What stops a drag: the constraints that, taken away one at a time, let the dragged points get (much) closer to
 * where they're being pulled. `order`: the constraints to try, likeliest first — it stops after `budgetMs`.
 * `lag`: how far short of the targets the points stay with everything in place. Leaves the sketch untouched.
 */
export function dragBlockers(sk: SketchFeature, ctx: EvalCtx, drag: DragTarget[], order: string[], budgetMs = 45): { lag: number; blockers: string[] } {
  const t0 = performance.now();
  if (!gcs || !drag.length) return { lag: 0, blockers: [] };
  const src = JSON.stringify(sk);
  const lagOf = (s: SketchFeature) => {
    let l = 0;
    for (const d of drag) { const p = s.points.find((q) => q.id === d.point); if (p) l = Math.max(l, Math.hypot(p.x - d.x, p.y - d.y)); }
    return l;
  };
  const base = JSON.parse(src) as SketchFeature;
  const r0 = solveSketch(base, ctx, drag);
  const lag = r0.ok ? lagOf(base) : lagOf(sk);
  const found: { id: string; gain: number }[] = [];
  for (const id of order) {
    if (performance.now() - t0 > budgetMs) break;
    const s = JSON.parse(src) as SketchFeature;
    s.constraints = s.constraints.filter((c) => c.id !== id);
    const r = solveSketch(s, ctx, drag);
    if (!r.ok) continue;
    const l = lagOf(s);
    if (l < lag * 0.5) found.push({ id, gain: lag - l });
  }
  found.sort((a, b) => b.gain - a.gain);
  return { lag, blockers: found.map((f) => f.id) };
}
