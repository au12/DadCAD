// A test print's answer, put to use: "the 5.1 one fits" becomes that hole's size (in the step that drilled it, or a step of
// its own), or what the printer's holes are given from now on. Plain data, tested in Node; the panel is ui/trial.ts.
import { evaluate, trimNum, type EvalCtx, type Units } from "../core/expr";
import { fitAdd } from "../core/fasteners";
import { uid, type Feature, type HoleFeature, type Trial, type Vec3 } from "../core/types";
import type { Fit } from "../core/calibration";
import type { FixSteps } from "./fixes";

/** the sizes to choose from (mm across, on top of what's drawn), and the ones to begin with: holes print small, pegs big */
export function sizesFor(what: Trial["what"] | "spot"): { all: number[]; first: number[] } {
  const run = (a: number, b: number) => { const out: number[] = []; for (let i = Math.round(a * 10); a < b ? i <= Math.round(b * 10) : i >= Math.round(b * 10); i += a < b ? 1 : -1) out.push(i / 10 || 0); return out; };
  return what === "hole" ? { all: run(-0.2, 0.5), first: run(0, 0.3) } : what === "post" ? { all: run(0.2, -0.5), first: run(0, -0.3) } : what === "thread" ? { all: run(0, 0.7), first: run(0, 0.3) } : { all: [0], first: [0] };
}
/** all of them too tight, or too loose: the next ones to try */
export function sizesAfter(t: Pick<Trial, "what" | "steps">, tight: boolean): number[] {
  const roomier = t.what !== "post" === tight, from = roomier ? Math.max(...t.steps) + 0.1 : Math.min(...t.steps) - 0.1;
  const next = [0, 1, 2, 3].map((k) => Math.round((from + (roomier ? k : -k) * 0.1) * 10) / 10 || 0);
  return t.what === "thread" ? next.filter((d) => d >= 0) : next.sort((a, b) => a - b);
}
/** lying on its side, as it's printed */
export const onItsSide = (axis: Vec3) => Math.abs(axis[2]) < Math.SQRT1_2 * Math.hypot(...axis);
/** "Hole Ø5", "Post Ø10", "M8 × 1.25 thread" */
export const trialName = (t: Pick<Trial, "what" | "dia" | "name">, d = 0) => (t.what === "thread" ? `${t.name} thread` : `${t.what === "hole" ? "Hole" : "Post"} Ø${trimNum(t.dia + d, 2)}`);

export interface ResizeOn { features: Feature[]; units: Units; ctx: EvalCtx }
/** an expression with `d` mm added: a plain number stays one, a formula keeps what it follows */
export function bumped(e: string, d: number, on: { units: Units; ctx: EvalCtx }): string {
  const mm = (x: number) => (on.units === "in" ? `${trimNum(x, 3)}mm` : trimNum(x, 3));
  if (/^\s*\d*\.?\d+\s*(mm|in|")?\s*$/.test(e)) { try { return mm(evaluate(e, on.ctx) + d); } catch { /* as a formula */ } }
  return `(${e || "0"}) ${d < 0 ? "-" : "+"} ${mm(Math.abs(d))}`;
}
/** the Hole step that drilled this hole, if one did and nothing's moved it since: which of its sizes this is, and how many holes it has */
export function holeStep(t: Pick<Trial, "round">, on: ResizeOn): { f: HoleFeature; key: "diameter" | "cbDiameter" } | null {
  const E = (e: string) => evaluate(e, on.ctx), { base: b, axis: a, r } = t.round, all = on.features;
  for (let i = all.length - 1; i >= 0; i--) {
    const f = all[i];
    if (f.suppressed) continue;
    if (["orient", "move", "scale", "mirror"].includes(f.type)) return null;
    if (f.type !== "hole" || f.tapped || !f.plane || !["simple", "counterbore", "countersink"].includes(f.kind)) continue;
    try {
      const n = f.plane.normal, x = f.plane.xDir, y: Vec3 = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
      if (Math.abs(Math.abs(n[0] * a[0] + n[1] * a[1] + n[2] * a[2]) - 1) > 1e-6) continue;
      const here = f.points.some(([u, v]) => { const p = f.plane.origin.map((q, k) => q + E(u) * x[k] + E(v) * y[k] - b[k]) as Vec3, along = p[0] * a[0] + p[1] * a[1] + p[2] * a[2]; return Math.hypot(...p.map((q, k) => q - along * a[k])) < 0.01; });
      if (!here) continue;
      if (Math.abs(E(f.diameter) + fitAdd(f.fit) - 2 * r) < 1e-3) return { f, key: "diameter" };
      if (f.kind === "counterbore" && Math.abs(E(f.cbDiameter) - 2 * r) < 1e-3) return { f, key: "cbDiameter" };
    } catch { /* (a step that doesn't work out didn't drill it) */ }
  }
  return null;
}
/** the part with this one `d` mm bigger (smaller) across, or a thread with that much more room */
export function resized(t: Trial, d: number, on: ResizeOn): FixSteps & { /** what the button says */ ask: string } {
  if (t.what === "thread") {
    const f = on.features.find((x) => x.id === t.thread), more = (e: string) => trimNum(evaluate(e || "0", { ...on.ctx, units: "mm" }) + d / 2, 3);
    const change = !f ? [] : f.type === "thread" ? [{ ...f, spec: { ...f.spec, clearance: more(f.spec.clearance) } } as Feature] : f.type === "hole" ? [{ ...f, thread: { ...f.thread, clearance: more(f.thread.clearance) } } as Feature] : [];
    return { add: [], change, label: "Loosen a thread", said: `${t.name} has ${trimNum(d, 2)} mm more room now`, ask: `Give this thread ${trimNum(d, 2)} mm more room` };
  }
  const size = trimNum(t.dia + d, 2), word = t.what === "hole" ? "hole" : "post", s = t.what === "hole" ? holeStep(t, on) : null;
  if (s) {
    const n = s.f.points.length;
    return { add: [], change: [{ ...s.f, [s.key]: bumped(s.f[s.key], d, on) } as Feature], label: `${s.f.name} to Ø${size}`, said: `${s.f.name} is Ø${size} now`, ask: n > 1 ? `Make these ${n} holes Ø${size}` : `Make this hole Ø${size}` };
  }
  const by = ((t.what === "hole" ? -1 : 1) * d) / 2, name = `${t.what === "hole" ? "Hole" : "Post"} to Ø${size}`;
  return { add: [{ id: uid("f"), name, type: "pressPull", faces: [{ body: t.body, p: t.p, n: t.n }], distance: `${trimNum(by, 3)}mm` } as Feature], change: [], label: name, said: `The ${word} is Ø${size} now`, ask: `Make this ${word} Ø${size}` };
}
/** the printer's own numbers with this added: every hole (upright, or lying on its side), or every thread. Null for a post */
export function forPrinter(t: Trial, d: number, fit: Fit): { fit: Fit; ask: string; said: string } | null {
  if (t.what === "post") return null;
  const now = t.adj;
  if (t.what === "thread") { const v = trimNum(Math.max(0, now.threads + d / 2), 3); return { fit: { ...fit, on: true, threads: v }, ask: "Loosen every thread I export", said: `Every thread gets ${v} mm more room on each side in what you export` }; }
  const side = onItsSide(t.round.axis), v = trimNum(Math.max(0, (side ? now.side : now.holes) + d), 3);
  // (only one of the two was measured: the other keeps what it had, and "on" makes both count)
  const next: Fit = side ? { ...fit, on: true, holes: fit.on ? fit.holes : "0", side: v } : { ...fit, on: true, holes: v, side: fit.on ? fit.side ?? fit.holes : fit.side };
  return { fit: next, ask: side ? "Do that to every sideways hole I export" : "Do that to every hole I export", said: `${side ? "Holes on their side" : "Holes"} are made ${v} mm wider in what you export. The design keeps its sizes` };
}
