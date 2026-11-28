// The sketch solver: a set of parameters (point coordinates, radii, curve parameters) and rules over them.
//
// How a solve goes:
// 1. Elimination. Rules that say "this equals that (+ a constant)" or "this is a number" (Coincident, Horizontal,
//    Vertical, Concentric, equal radii, horizontal/vertical distances, Lock, a radius's value) are solved exactly by
//    merging parameters into classes (union–find with offsets) or pinning them. What's left is far smaller. A link
//    that would close a loop or re-pin a pinned value adds nothing new — or contradicts what's there — so it's kept as
//    an ordinary equation instead, where the rank test below finds it.
// 2. Splitting. The remaining equations fall into independent groups (no shared class); each is solved on its own.
// 3. Solving. Levenberg–Marquardt with identity damping and minimum-norm steps (Δ = −Jᵀ(JJᵀ + λI)⁻¹r when there are
//    fewer equations than unknowns): geometry that doesn't have to move doesn't. The linear systems are factored
//    sparsely (linalg.ts). If that doesn't get there: Powell's dogleg, then "keeping shapes" (every line's length and
//    radius held while solving, then let go), then a small nudge; then the failed groups once more without merging.
//    A drag's targets are soft goals: first pulled towards together with the rules (the goals lightly weighted), then
//    the rules alone are polished to full accuracy from there.
// 4. Diagnosis. The equations' derivatives at the solution, taken oldest first, show which equations add nothing
//    (rank): degrees of freedom, which parameters are still free, and — only when something does depend on something
//    else — the exact groups: newest-first, the constraints that only repeat others (redundant), and the sets that
//    can't all hold (conflicting). When a solve fails with no contradiction in sight it looks again — at what every
//    answer squashed, at the start, and at the rules still pulling against each other where it stopped.
// Guards keep a solve from "succeeding" by collapsing geometry: a line squashed to a point, or a radius to nothing,
// meets almost any rule (a zero-length line points every way at once) — and from running off towards infinity. Such
// an answer isn't taken; the solver looks for another, and if there's none it says so (with the clash).
// More in docs/solver.md, including how to add a kind of rule.
import { orderedQR, spanProjections, SparseGram, type CSR } from "./linalg";
import { Distance, Linear, Pin, type Rule } from "./rules";

export interface SolveOptions {
  /** soft goals (a drag's targets): reached as far as the rules allow */
  goals?: Rule[];
  /** work out which rules repeat or contradict others (default true; drags skip it) */
  diagnose?: boolean;
  /** largest residual (a length) that counts as satisfied; default 1e-9 × the system's scale */
  tol?: number;
  maxIter?: number;
}

export interface Report {
  ok: boolean;
  /** largest leftover residual of the rules */
  residual: number;
  /** tags of rules in sets that can't all hold together */
  conflicting: string[];
  /** each set of rules that can't all hold together */
  conflictGroups: string[][];
  /** tags of rules that only repeat others: removing all of them leaves the sketch held exactly the same way */
  redundant: string[];
  /** for each redundant rule, the rules it repeats */
  redundantBy: Record<string, string[]>;
  /**
   * no contradiction proven, but the solve didn't reach a solution from here; `conflicting` then lists the rules that
   * pull against each other where it got stuck (if it could tell)
   */
  stuck?: boolean;
  /** guards (by tag) that every answer found would have broken: what the rules can only meet by squashing */
  squashed?: string[];
}

export interface Analysis extends Report {
  /** degrees of freedom: how many independent ways the geometry can still move */
  dof: number;
  /** per parameter: 1 if the rules pin it down completely (to first order) */
  pinned: Uint8Array;
}

/** how a parameter relates to its class: x = classValue + off (or, for a pinned class, a constant) */
interface Classes {
  root: Int32Array; off: Float64Array;
  /** class index per parameter (−1: constant) */
  cls: Int32Array;
  /** per root: pinned to this value (NaN: free) */
  constVal: Float64Array;
  /** values of the free classes */
  z: Float64Array;
  /** the links that were applied, as a forest over parameters (for explaining dependencies) */
  edges: { a: number; b: number; rule: number }[];
  /** per root: where its pinned value came from (a parameter, and the rule that pinned it, −1 for fixed geometry) */
  pinSrc: Map<number, { p: number; rule: number }>;
  /** the rules left to iterate on (indices into rules), in order */
  numeric: number[];
}

interface Group { classes: number[]; rules: number[] }
interface Guard { vars: number[]; min: number; tag: string }

const EPS_RANK = 1e-9;

/**
 * Has an iteration stopped getting anywhere? (less than a thousandth off the cost over the last 10 steps: settled into
 * the best compromise of rules that can't all hold — a solve still on its way, however slowly, sheds far more)
 */
function stalled(hist: number[], F: number) {
  hist.push(F);
  return hist.length > 10 && F > 0.999 * hist[hist.length - 11];
}

export class System {
  private vals: number[] = [];
  private fixedP: boolean[] = [];
  readonly rules: Rule[] = [];
  /** tags that aren't the user's constraints (never picked as the redundant one) */
  readonly internal = new Set<string>();
  /** a typical length of the model (sets the tolerances) */
  scale = 1;
  /** how far anything may move in a solve: an answer further off than this ran away to infinity, and isn't one */
  reach = Infinity;
  private zStart = new Float64Array(0);

  addParam(value: number, fixed = false): number { this.vals.push(value); this.fixedP.push(fixed); return this.vals.length - 1; }
  get size() { return this.vals.length; }
  value(i: number) { return this.vals[i]; }
  isFixed(i: number) { return this.fixedP[i]; }
  add(rule: Rule, internal = false) { this.rules.push(rule); if (internal) this.internal.add(rule.tag); return rule; }

  private guards: Guard[] = [];
  /**
   * Keep apart: two points ([ax, ay, bx, by]) at least `min` apart, or one parameter ([r]) at least `min`. Only
   * guards that hold at the start and that the links don't force shut (a line whose ends the user joined) apply.
   * `tag` names it in a report (the line or circle).
   */
  guard(vars: number[], min: number, tag = "") { this.guards.push({ vars, min, tag }); }

  /** solve; on success the parameters take the new values (on failure they're left as they were) */
  solve(opts: SolveOptions = {}): Report {
    const run = this.run(opts, false);
    if (run.report.ok) for (let i = 0; i < this.vals.length; i++) this.vals[i] = run.x[i];
    return run.report;
  }

  /** solve (without changing anything) and say how constrained it is */
  analyze(opts: SolveOptions = {}): Analysis {
    const run = this.run({ ...opts, goals: [], diagnose: true }, true);
    return { ...run.report, dof: run.dof, pinned: run.pinned };
  }

  // ------------------------------------------------------------------------------------------- the run

  private tol(opts: SolveOptions) { return opts.tol ?? 1e-9 * Math.max(1, this.scale); }

  private run(opts: SolveOptions, analyse: boolean): { report: Report; x: Float64Array; dof: number; pinned: Uint8Array } {
    const tol = this.tol(opts);
    const x0 = Float64Array.from(this.vals);
    const C = this.classes(x0);
    this.active = this.guards.filter((g) => this.gap(g, x0) >= g.min && !this.forcedShut(g, C));
    this.squashed = new Set(); this.suspects = new Set();
    this.startGap = new Map(this.active.map((g) => [g, this.gap(g, x0)]));
    // rules that take a direction from two points the links have made one (a line whose ends were joined): they can't
    // hold — named with the links that joined them, and left out of the solve
    const minGap = 1e-6 * Math.max(1, this.scale), adj = this.linkAdj(C), illPosed: string[][] = [];
    this.skip = new Set();
    this.rules.forEach((rule, ri) => {
      for (const nd of rule.needs ?? []) {
        if (!this.forcedShut({ vars: nd, min: minGap, tag: "" }, C)) continue;
        this.skip.add(ri);
        const tags = new Set([rule.tag]);
        for (const k of [...this.linkPath(nd[0], nd[2], adj), ...this.linkPath(nd[1], nd[3], adj)]) tags.add(this.rules[k].tag);
        illPosed.push([...tags]);
        break;
      }
    });
    const goals = opts.goals ?? [];
    const groups = this.groups(C, goals);
    const report: Report = { ok: true, residual: 0, conflicting: [], conflictGroups: [], redundant: [], redundantBy: {} };
    const z = C.z, zStart = Float64Array.from(C.z);
    // goals on parameters no rule touches: just go there
    for (const g of goals) for (const p of g.vars) {
      const k = C.cls[p];
      if (k >= 0 && !groups.byClass.has(k) && g instanceof Pin) z[k] = g.value - C.off[p];
    }
    const solveAll = (CC: Classes, gg: ReturnType<System["groups"]>) => {
      let w = 0;
      const failed: number[] = [];
      for (const grp of gg.list) {
        const soft = goals.filter((g) => g.vars.some((p) => CC.cls[p] >= 0 && gg.byClass.get(CC.cls[p]) === grp));
        const res = this.solveGroup(CC, grp, soft, tol, opts.maxIter ?? 100);
        if (!(res <= tol * 10)) failed.push(...grp.rules);
        w = Math.max(w, res);
      }
      // rules with nothing left to vary: they hold or they don't
      const xx = this.expand(CC);
      for (const ri of gg.fixedRules) w = Math.max(w, this.maxResidual(ri, xx));
      return { w, x: xx, failed };
    };
    let { w: worst, x, failed } = solveAll(C, groups);
    if (!(worst <= tol * 10) && failed.length) {
      // stuck in a dip from the merged start (everything a link ties together starting from the average of where its
      // parts are): try the way round that doesn't merge first — every parameter from exactly where it is, the links
      // solved along with the rest. Only what failed starts over; the rest starts (and so stays) where it got to.
      const redo = new Set<number>(); for (const ri of failed) for (const p of this.rules[ri].vars) redo.add(p);
      const xs = Float64Array.from(x, (v, i) => (redo.has(i) ? x0[i] : v));
      const C2 = this.classes(xs, false), g2 = this.groups(C2, goals);
      for (const g of goals) for (const p of g.vars) { const k = C2.cls[p]; if (k >= 0 && !g2.byClass.has(k) && g instanceof Pin) C2.z[k] = g.value - C2.off[p]; }
      const t = solveAll(C2, g2);
      if (t.w < worst || !(worst === worst)) {
        worst = t.w; x = t.x;
        // carry it into the merged picture (for the diagnosis)
        for (let i = 0; i < x.length; i++) if (C.cls[i] >= 0) C.z[C.cls[i]] = x[i] - C.off[i];
      }
    }
    report.residual = worst;
    report.ok = worst <= tol * 10 && !illPosed.length;
    let pinned = new Uint8Array(0), dof = 0, squashTold = false;
    if (opts.diagnose !== false || analyse) {
      const d = this.diagnose(C, groups, x, tol, analyse);
      Object.assign(report, d.report);
      pinned = d.pinned; dof = d.dof;
      for (const g of illPosed) { report.conflictGroups.push(g); report.conflicting.push(...g); }
      if (!report.ok && !report.conflicting.length) {
        // no contradiction in sight where it stopped. Look again: what the rules squash (if every answer squashed
        // something), then at the start (a solved sketch with one rule added: exactly what that rule clashes with)
        const found = (r: Partial<Report>) => { if (r.conflicting?.length) { report.conflicting = r.conflicting; report.conflictGroups = r.conflictGroups!; return true; } return false; };
        if ((this.squashed.size || this.suspects.size) && found(this.keepDiagnosis(x0, x, tol))) squashTold = true;
        else
          if (!found(this.diagnose(C, groups, this.expand(C, zStart), tol, false).report)) {
            // still nothing proven: name the rules pulling against each other where it got stuck (it may yet be
            // possible from somewhere else — so `stuck` stays)
            const st = this.stress(C, groups, x, tol);
            if (st.length) { report.conflicting = st; report.conflictGroups = [st]; report.stuck = true; }
          }
      }
      // a contradiction found means it can't be solved, however close it came
      if (report.conflicting.length) report.ok = false;
      report.conflicting = [...new Set(report.conflicting)];
      if (!report.ok && !report.conflicting.length) report.stuck = true;
    } else if (!report.ok) report.stuck = true;
    // "it would squash X" is the story only when that's what showed the clash (or nothing else did): Parallel on a
    // horizontal and a vertical line clashes plainly, whatever an answer squashing one of them would look like
    if (!report.ok && this.squashed.size && (squashTold || !report.conflicting.length)) report.squashed = [...this.squashed].map((g) => g.tag);
    return { report, x, dof, pinned };
  }

  // ------------------------------------------------------------------------------------------- 1. elimination

  /** `eliminate` false: no merging (every link stays an equation) — a different way in for a stuck solve */
  private classes(x0: Float64Array, eliminate = true): Classes {
    const n = x0.length;
    const parent = Int32Array.from({ length: n }, (_, i) => i), off = new Float64Array(n); // x_i = x_parent + off_i
    const constVal = new Float64Array(n).fill(NaN);
    const pinSrc = new Map<number, { p: number; rule: number }>();
    for (let i = 0; i < n; i++) if (this.fixedP[i]) { constVal[i] = x0[i]; pinSrc.set(i, { p: i, rule: -1 }); }
    const find = (i: number): number => {
      let r = i, o = 0;
      while (parent[r] !== r) { o += off[r]; r = parent[r]; }
      // path compression (offsets to the root)
      let k = i, acc = o;
      while (parent[k] !== k) { const next = parent[k], ok = off[k]; parent[k] = r; off[k] = acc; acc -= ok; k = next; }
      return r;
    };
    const offOf = (i: number) => { find(i); return parent[i] === i ? 0 : off[i]; };
    const edges: Classes["edges"] = [], numeric: number[] = [];
    this.rules.forEach((rule, ri) => {
      const L = rule.link;
      if (!L || !eliminate) { numeric.push(ri); return; }
      if ("b" in L) {
        const ra = find(L.a), rb = find(L.b), oa = offOf(L.a), ob = offOf(L.b);
        if (ra === rb) { numeric.push(ri); return; } // closes a loop: adds nothing new, or contradicts
        const ca = !isNaN(constVal[ra]), cb = !isNaN(constVal[rb]);
        if (ca && cb) { numeric.push(ri); return; } // both pinned: holds already, or can't
        // x_b = x_a + offset → x_rb + ob = x_ra + oa + offset
        if (cb) { parent[ra] = rb; off[ra] = ob - oa - L.offset; } // keep the pinned root on top
        else { parent[rb] = ra; off[rb] = oa + L.offset - ob; }
        edges.push({ a: L.a, b: L.b, rule: ri });
      } else {
        const r = find(L.a);
        if (!isNaN(constVal[r])) { numeric.push(ri); return; }
        constVal[r] = L.value - offOf(L.a);
        pinSrc.set(r, { p: L.a, rule: ri });
      }
    });
    // classes: one per free root, its value the mean of what its members say (the least-motion start)
    const root = new Int32Array(n), o = new Float64Array(n), cls = new Int32Array(n).fill(-1);
    const idx = new Map<number, number>(), sum: number[] = [], cnt: number[] = [];
    for (let i = 0; i < n; i++) {
      const r = find(i); root[i] = r; o[i] = parent[i] === i ? 0 : off[i];
      if (!isNaN(constVal[r])) continue;
      let k = idx.get(r);
      if (k == null) { k = sum.length; idx.set(r, k); sum.push(0); cnt.push(0); }
      cls[i] = k; sum[k] += x0[i] - o[i]; cnt[k]++;
    }
    const z = Float64Array.from(sum, (s, k) => s / cnt[k]);
    const cv = new Float64Array(n).fill(NaN);
    for (let i = 0; i < n; i++) if (!isNaN(constVal[i]) && parent[i] === i) cv[i] = constVal[i];
    return { root, off: o, cls, constVal: cv, z, edges, pinSrc, numeric };
  }

  /** every parameter's value from the classes */
  private expand(C: Classes, z = C.z): Float64Array {
    const n = C.root.length, x = new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = C.cls[i] >= 0 ? z[C.cls[i]] + C.off[i] : C.constVal[C.root[i]] + C.off[i];
    return x;
  }

  // ------------------------------------------------------------------------------------------- 2. splitting

  private groups(C: Classes, goals: Rule[]) {
    const nc = C.z.length, p = Int32Array.from({ length: nc }, (_, i) => i);
    const f = (i: number): number => { while (p[i] !== i) { p[i] = p[p[i]]; i = p[i]; } return i; };
    const fixedRules: number[] = [];
    const ruleCls = (r: Rule) => [...new Set(r.vars.map((v) => C.cls[v]).filter((k) => k >= 0))];
    const numeric = C.numeric.filter((ri) => !this.skip.has(ri));
    for (const ri of numeric) {
      const ks = ruleCls(this.rules[ri]);
      if (!ks.length) { fixedRules.push(ri); continue; }
      for (const k of ks.slice(1)) p[f(k)] = f(ks[0]);
    }
    for (const g of goals) { const ks = ruleCls(g); for (const k of ks.slice(1)) p[f(k)] = f(ks[0]); }
    const map = new Map<number, Group>(), byClass = new Map<number, Group>();
    for (const ri of numeric) {
      const ks = ruleCls(this.rules[ri]); if (!ks.length) continue;
      const r = f(ks[0]);
      let g = map.get(r); if (!g) { g = { classes: [], rules: [] }; map.set(r, g); }
      g.rules.push(ri);
    }
    for (let k = 0; k < nc; k++) { const g = map.get(f(k)); if (g) { g.classes.push(k); byClass.set(k, g); } }
    return { list: [...map.values()], byClass, fixedRules };
  }

  // ------------------------------------------------------------------------------------------- guards

  private active: Guard[] = [];
  /** rules left out of the solve (they can't hold: see run) */
  private skip = new Set<number>();
  /** guards that answers found in this run would have broken */
  private squashed = new Set<Guard>();
  /** guards that attempts shrank towards nothing (see collapsed) */
  private suspects = new Set<Guard>();
  private startGap = new Map<Guard, number>();
  private gap(g: { vars: number[] }, x: Float64Array) {
    const v = g.vars;
    return v.length === 1 ? x[v[0]] : Math.hypot(x[v[2]] - x[v[0]], x[v[3]] - x[v[1]]);
  }
  /** the links make the two points one (the user joined a line's ends, or set a radius to nothing) */
  private forcedShut(g: Guard, C: Classes) {
    const same = (a: number, b: number) => C.root[a] === C.root[b] && Math.abs(C.off[a] - C.off[b]) < g.min;
    const v = g.vars;
    if (v.length === 1) return C.cls[v[0]] < 0 && C.constVal[C.root[v[0]]] + C.off[v[0]] < g.min;
    return same(v[0], v[2]) && same(v[1], v[3]);
  }
  /** the guards a group could break */
  private guardsOf(C: Classes, grp: Group): Guard[] {
    const mine = new Set(grp.classes);
    return this.active.filter((g) => g.vars.some((p) => mine.has(C.cls[p])));
  }
  /**
   * Has the group (at C.z) collapsed something it mustn't — or run off towards infinity (a line parallel to another
   * that it also has to rise across "meets" both a hundred million mm out)? `res`: its residual there — if that counts
   * as solved, the guards it broke are noted (every answer squashing the same thing is how a clash with it shows)
   */
  private collapsed(C: Classes, gs: Guard[], res = Infinity, tol = 0, grp?: Group) {
    const x = this.expand(C);
    let away = false;
    if (grp && isFinite(this.reach)) for (const k of grp.classes) { const d = Math.abs(C.z[k] - this.zStart[k]); if (!(d <= this.reach)) { away = true; break; } }
    if (!gs.length) return away;
    const small = gs.filter((g) => this.gap(g, x) < g.min), big = gs.filter((g) => !(this.gap(g, x) <= this.reach));
    if (res <= tol * 10) { for (const g of small) this.squashed.add(g); for (const g of big) this.suspects.add(g); }
    // heading that way without getting there (shrunk to a hundredth): a suspect, if nothing else explains a failure
    for (const g of gs) if (this.gap(g, x) < 1e-2 * (this.startGap.get(g) ?? 0)) this.suspects.add(g);
    return away || small.length > 0 || big.length > 0;
  }

  private maxResidual(ri: number, x: Float64Array): number {
    const rule = this.rules[ri], r = new Float64Array(rule.size);
    rule.eval(x, r, 0, null, 0);
    let m = 0; for (const v of r) m = Math.max(m, Math.abs(v)); return m;
  }

  // ------------------------------------------------------------------------------------------- 3. solving

  /** one group's sparse Jacobian layout over its classes, for the given rules (hard first, then soft) */
  private layout(C: Classes, classes: number[], rules: Rule[], weights: number[]) {
    const col = new Map<number, number>(); classes.forEach((k, i) => col.set(k, i));
    const rows: { rule: number; k: number }[] = [];
    const ptr: number[] = [0], cols: number[] = [];
    const slot: Int32Array[] = []; // per rule: for each (k, j) the position in vals (or −1)
    rules.forEach((rule, ri) => {
      const nv = rule.vars.length, s = new Int32Array(rule.size * nv).fill(-1);
      for (let k = 0; k < rule.size; k++) {
        const here = new Map<number, number>();
        for (let j = 0; j < nv; j++) {
          const c = C.cls[rule.vars[j]]; if (c < 0) continue;
          const cc = col.get(c); if (cc == null) continue;
          let pos = here.get(cc);
          if (pos == null) { pos = cols.length; cols.push(cc); here.set(cc, pos); }
          s[k * nv + j] = pos;
        }
        rows.push({ rule: ri, k });
        ptr.push(cols.length);
      }
      slot.push(s);
    });
    const A: CSR = { m: rows.length, n: classes.length, ptr: Int32Array.from(ptr), cols: Int32Array.from(cols), vals: new Float64Array(cols.length) };
    return { A, rows, slot, col, weights };
  }

  /** evaluate residuals (and, with jac, A's values) at z; `shift` is taken off the first rows (continuation) */
  private evalGroup(C: Classes, L: ReturnType<System["layout"]>, rules: Rule[], z: Float64Array, r: Float64Array, jac: boolean, x: Float64Array, shift?: Float64Array) {
    // the full parameter vector for this z (only this group's classes differ)
    for (let i = 0; i < x.length; i++) if (C.cls[i] >= 0 && L.col.has(C.cls[i])) x[i] = z[C.cls[i]] + C.off[i];
    if (jac) L.A.vals.fill(0);
    let ro = 0;
    rules.forEach((rule, ri) => {
      const nv = rule.vars.length, need = rule.size * nv;
      if (this.blk.length < need) this.blk = new Float64Array(need * 2);
      rule.eval(x, r, ro, jac ? this.blk : null, 0);
      const w = L.weights[ri];
      for (let k = 0; k < rule.size; k++) r[ro + k] *= w;
      if (jac) {
        const s = L.slot[ri], b = this.blk;
        for (let t = 0; t < need; t++) if (s[t] >= 0) L.A.vals[s[t]] += w * b[t];
      }
      ro += rule.size;
    });
    if (shift) for (let i = 0; i < shift.length; i++) r[i] -= shift[i];
  }
  private blk = new Float64Array(64);

  /** solve one group in place (C.z); returns the largest residual of its rules afterwards */
  private solveGroup(C: Classes, grp: Group, soft: Rule[], tol: number, maxIter: number): number {
    const hard = grp.rules.map((i) => this.rules[i]);
    const z0 = Float64Array.from(C.z);
    this.zStart = z0;
    const gs = this.guardsOf(C, grp);
    if (soft.length) {
      // a drag: pull towards the goals together with the rules, then hold to the rules alone — halving the pull if
      // the rules can't be met from where that got to (a long drag across a fold)
      for (let frac = 1, tries = 0; tries < 4; tries++, frac /= 2) {
        C.z.set(z0);
        const goals = frac === 1 ? soft : soft.map((g) => g instanceof Pin ? new Pin(g.tag, g.vars[0], C.z[C.cls[g.vars[0]]] + C.off[g.vars[0]] + frac * (g.value - (C.z[C.cls[g.vars[0]]] + C.off[g.vars[0]]))) : g);
        this.lm(C, grp, [...hard, ...goals], [...hard.map(() => 1), ...goals.map(() => 0.01)], hard.length, tol, 60, false);
        const res = this.lm(C, grp, hard, hard.map(() => 1), hard.length, tol, maxIter, true);
        if (res <= tol && !this.collapsed(C, gs, res, tol, grp)) return res;
      }
      C.z.set(z0);
    }
    let best = Infinity, bestZ = Float64Array.from(z0);
    const ones = hard.map(() => 1);
    // Levenberg–Marquardt; then Powell's dogleg (a trust region on the step length — a different path, which gets
    // round some dips the first falls into); then keeping shapes (below); then from a slightly nudged start (off a
    // singular one: points all on one line, a zero-length direction)
    const tries: ((C: Classes) => number)[] = [
      (C) => this.lm(C, grp, hard, ones, hard.length, tol, maxIter, true),
      (C) => this.dogleg(C, grp, hard, tol, maxIter),
      (C) => this.keepingShapes(C, grp, hard, gs, tol, maxIter),
      (C) => { this.jitter(C, grp); return this.lm(C, grp, hard, ones, hard.length, tol, maxIter, true); },
    ];
    for (const t of tries) {
      C.z.set(z0);
      const res = t(C);
      if (this.collapsed(C, gs, res, tol, grp)) continue; // "solved" by squashing something (or running away): not an answer
      if (res < best) { best = res; bestZ = Float64Array.from(C.z); }
      if (res <= tol) break;
    }
    C.z.set(bestZ);
    if (best === Infinity) {
      // every way in collapsed something: stay at the start, and say how far off that is
      const L = this.layout(C, grp.classes, hard, ones), r = new Float64Array(L.A.m);
      this.evalGroup(C, L, hard, C.z, r, false, this.expand(C));
      best = 0; for (const v of r) best = Math.max(best, Math.abs(v));
      // ...unless the start is itself squashed: the links merged it shut (a line made vertical whose end is already on
      // a level line through its other end). Its rules hold there, so it passed for solved — with the line gone.
      if (this.collapsed(C, gs, Infinity, 0, grp)) return Infinity;
    }
    return best;
  }

  /**
   * Solve while keeping every line's length and every radius as they are (as goals as firm as the rules: where they
   * can't all hold, the best compromise), then hold to the rules alone from there. Connected geometry moves together instead of the nearest point going alone —
   * which is what gets round a line that would otherwise be dragged through zero length on the way (a point moving
   * straight through the other end of its line), where its direction is lost and the solve stalls.
   */
  private keepingShapes(C: Classes, grp: Group, hard: Rule[], gs: Guard[], tol: number, maxIter: number): number {
    if (!gs.length) return Infinity;
    const x = this.expand(C);
    const keep = gs.map((g) => {
      const v = g.vars;
      return v.length === 4 ? new Distance("#shape", [v[0], v[1]], [v[2], v[3]], this.gap(g, x)) : new Linear("#shape", [v[0]], [1], x[v[0]]);
    });
    this.lm(C, grp, [...hard, ...keep], [...hard.map(() => 1), ...keep.map(() => 1)], hard.length, tol, maxIter, false);
    return this.lm(C, grp, hard, hard.map(() => 1), hard.length, tol, maxIter, true);
  }

  /** a small, repeatable nudge (a thousandth of the model's size) off a singular start */
  private jitter(C: Classes, grp: Group) {
    let s = 12345;
    const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff - 0.5; };
    const h = Math.max(1, this.scale) * 1e-3;
    for (const k of grp.classes) C.z[k] += h * rnd();
  }

  /**
   * Levenberg–Marquardt on one group (C.z changes in place). `nHard`: the first rules must hold; the rest are goals.
   * Returns the largest residual of the hard rules at the end.
   */
  private lm(C: Classes, grp: Group, rules: Rule[], weights: number[], nHard: number, tol: number, maxIter: number, polish: boolean, shift?: Float64Array): number {
    const L = this.layout(C, grp.classes, rules, weights);
    const A = L.A, m = A.m, n = A.n;
    const hardRows = rules.slice(0, nHard).reduce((s, r) => s + r.size, 0);
    const z = C.z, x = this.expand(C);
    const r = new Float64Array(m), r2 = new Float64Array(m);
    const zg = Float64Array.from(grp.classes, (k) => z[k]);
    const zTry = new Float64Array(z.length); zTry.set(z);
    const setZ = (vals: Float64Array, target: Float64Array) => { grp.classes.forEach((k, i) => { target[k] = vals[i]; }); };
    const hardMax = (v: Float64Array) => { let s = 0; for (let i = 0; i < hardRows; i++) s = Math.max(s, Math.abs(v[i])); return s; };
    const cost = (v: Float64Array) => { let s = 0; for (let i = 0; i < m; i++) s += v[i] * v[i]; return s / 2; };
    if (!m) return 0;
    this.evalGroup(C, L, rules, z, r, true, x, shift);
    let F = cost(r);
    if (polish && hardMax(r) <= tol * 0.1) return hardMax(r);
    const dual = m <= n;
    const G = new SparseGram(A, dual);
    const dg = G.diagonal();
    let dgMax = 1; for (const v of dg) dgMax = Math.max(dgMax, v);
    let mu = 1e-3 * dgMax, nu = 2;
    const y = new Float64Array(G.size), g = new Float64Array(n), d = new Float64Array(n), Ad = new Float64Array(m);
    const hist: number[] = [];
    for (let it = 0; it < maxIter; it++) {
      const hm = hardMax(r);
      if (polish && hm <= tol * 0.1) break;
      if (hm > tol && stalled(hist, F)) break;
      // g = Aᵀr
      g.fill(0);
      for (let i = 0; i < m; i++) for (let k = A.ptr[i]; k < A.ptr[i + 1]; k++) g[A.cols[k]] += A.vals[k] * r[i];
      let gmax = 0; for (let j = 0; j < n; j++) gmax = Math.max(gmax, Math.abs(g[j]));
      if (gmax < 1e-15 * Math.max(1, this.scale)) break; // nowhere downhill: a solution, or as close as it gets
      if (!G.factor(mu)) { mu *= 10; nu = 2; if (mu > 1e20) break; continue; }
      if (dual) {
        // d = −Aᵀ(AAᵀ + μI)⁻¹ r
        for (let i = 0; i < m; i++) y[i] = -r[i];
        G.solve(y, y);
        d.fill(0);
        for (let i = 0; i < m; i++) for (let k = A.ptr[i]; k < A.ptr[i + 1]; k++) d[A.cols[k]] += A.vals[k] * y[i];
      } else {
        for (let j = 0; j < n; j++) y[j] = -g[j];
        G.solve(y, d);
      }
      // predicted decrease: −gᵀd − ½|Ad|²
      Ad.fill(0);
      for (let i = 0; i < m; i++) { let s = 0; for (let k = A.ptr[i]; k < A.ptr[i + 1]; k++) s += A.vals[k] * d[A.cols[k]]; Ad[i] = s; }
      let gd = 0, ad = 0; for (let j = 0; j < n; j++) gd += g[j] * d[j]; for (let i = 0; i < m; i++) ad += Ad[i] * Ad[i];
      const pred = -gd - ad / 2;
      let dn = 0, zn = 0; for (let j = 0; j < n; j++) { dn += d[j] * d[j]; zn += zg[j] * zg[j]; }
      const zNew = Float64Array.from(zg, (v, j) => v + d[j]);
      setZ(zNew, zTry);
      this.evalGroup(C, L, rules, zTry, r2, false, x, shift);
      const F2 = cost(r2);
      const rho = pred > 0 ? (F - F2) / pred : -1;
      if (rho > 0 && F2 < F) {
        zg.set(zNew); setZ(zg, z);
        this.evalGroup(C, L, rules, z, r, true, x, shift);
        const gain = F - F2; F = cost(r);
        mu *= Math.max(1 / 3, 1 - Math.pow(2 * rho - 1, 3)); nu = 2;
        // the goals can't get any closer (a drag pulling against the rules): stop
        if (!polish && hardMax(r) <= tol && gain <= 1e-14 * Math.max(F, 1e-30)) break;
      } else {
        mu *= nu; nu *= 2;
        if (mu > 1e20 * dgMax) break;
      }
      if (Math.sqrt(dn) <= 1e-15 * (Math.sqrt(zn) + Math.max(1, this.scale) * 1e-3)) break;
    }
    setZ(zg, z);
    return hardMax(r);
  }

  /**
   * Powell's dogleg on one group (hard rules only; C.z changes in place): the step is the Gauss–Newton (minimum-norm)
   * step if it fits in the trust region, else the steepest-descent step, else the path between them cut at the
   * region's edge; the region grows or shrinks with how well the step did. Returns the largest residual at the end.
   */
  private dogleg(C: Classes, grp: Group, rules: Rule[], tol: number, maxIter: number): number {
    const L = this.layout(C, grp.classes, rules, rules.map(() => 1));
    const A = L.A, m = A.m, n = A.n;
    if (!m) return 0;
    const z = C.z, x = this.expand(C);
    const r = new Float64Array(m), r2 = new Float64Array(m);
    const zg = Float64Array.from(grp.classes, (k) => z[k]), zTry = Float64Array.from(z);
    const setZ = (vals: Float64Array, target: Float64Array) => { grp.classes.forEach((k, i) => { target[k] = vals[i]; }); };
    const rmax = (v: Float64Array) => { let s = 0; for (let i = 0; i < m; i++) s = Math.max(s, Math.abs(v[i])); return s; };
    const cost = (v: Float64Array) => { let s = 0; for (let i = 0; i < m; i++) s += v[i] * v[i]; return s / 2; };
    this.evalGroup(C, L, rules, z, r, true, x);
    if (rmax(r) <= tol * 0.1) return rmax(r);
    let F = cost(r);
    const dual = m <= n, G = new SparseGram(A, dual);
    const g = new Float64Array(n), gn = new Float64Array(n), sd = new Float64Array(n), d = new Float64Array(n), y = new Float64Array(G.size), Ag = new Float64Array(m), Ad = new Float64Array(m);
    let radius = Math.max(1e-3, 0.1 * Math.max(1, this.scale));
    const mul = (v: Float64Array, out: Float64Array) => { for (let i = 0; i < m; i++) { let s = 0; for (let k = A.ptr[i]; k < A.ptr[i + 1]; k++) s += A.vals[k] * v[A.cols[k]]; out[i] = s; } };
    const norm = (v: Float64Array) => { let s = 0; for (const t of v) s += t * t; return Math.sqrt(s); };
    let gnOk = false;
    const steps = () => {
      g.fill(0);
      for (let i = 0; i < m; i++) for (let k = A.ptr[i]; k < A.ptr[i + 1]; k++) g[A.cols[k]] += A.vals[k] * r[i];
      mul(g, Ag);
      let gg = 0, agg = 0; for (const t of g) gg += t * t; for (const t of Ag) agg += t * t;
      const alpha = agg > 0 ? gg / agg : 0;
      for (let j = 0; j < n; j++) sd[j] = -alpha * g[j];
      // Gauss–Newton (minimum norm, with a whisper of damping for rank-deficient systems)
      const dg = G.diagonal(); let dmax = 1; for (const v of dg) dmax = Math.max(dmax, v);
      gnOk = G.factor(1e-12 * dmax);
      if (!gnOk) return;
      if (dual) {
        for (let i = 0; i < m; i++) y[i] = -r[i];
        G.solve(y, y); gn.fill(0);
        for (let i = 0; i < m; i++) for (let k = A.ptr[i]; k < A.ptr[i + 1]; k++) gn[A.cols[k]] += A.vals[k] * y[i];
      } else { for (let j = 0; j < n; j++) y[j] = -g[j]; G.solve(y, gn); }
    };
    steps();
    const hist: number[] = [];
    for (let it = 0; it < maxIter; it++) {
      if (rmax(r) <= tol * 0.1) break;
      if (stalled(hist, F)) break;
      const ngn = gnOk ? norm(gn) : Infinity, nsd = norm(sd);
      if (gnOk && ngn <= radius) d.set(gn);
      else if (nsd >= radius || !gnOk) { const k = nsd > 0 ? radius / nsd : 0; for (let j = 0; j < n; j++) d[j] = k * sd[j]; }
      else {
        // from the steepest-descent point towards the Gauss–Newton point, to the edge: |sd + t(gn − sd)| = radius
        let a = 0, b = 0, c = -radius * radius;
        for (let j = 0; j < n; j++) { const w = gn[j] - sd[j]; a += w * w; b += 2 * sd[j] * w; c += sd[j] * sd[j]; }
        const t = a > 0 ? (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a) : 0;
        for (let j = 0; j < n; j++) d[j] = sd[j] + t * (gn[j] - sd[j]);
      }
      mul(d, Ad);
      let gd = 0, ad = 0; for (let j = 0; j < n; j++) gd += g[j] * d[j]; for (const t of Ad) ad += t * t;
      const pred = -gd - ad / 2;
      const zNew = Float64Array.from(zg, (v, j) => v + d[j]);
      setZ(zNew, zTry);
      this.evalGroup(C, L, rules, zTry, r2, false, x);
      const F2 = cost(r2), rho = pred > 0 ? (F - F2) / pred : -1, nd = norm(d);
      if (rho > 0.75) radius = Math.max(radius, 3 * nd);
      else if (rho < 0.25) radius = nd / 2;
      if (rho > 0 && F2 < F) {
        zg.set(zNew); setZ(zg, z);
        this.evalGroup(C, L, rules, z, r, true, x);
        F = cost(r);
        steps();
      }
      if (radius < 1e-15 * Math.max(1, this.scale)) break;
    }
    setZ(zg, z);
    return rmax(r);
  }

  // ------------------------------------------------------------------------------------------- 4. diagnosis

  /** each rule's rows of the Jacobian at x over the given columns (parameter → column), normalised; and residuals */
  private denseRows(ruleIdx: number[], x: Float64Array, colOf: (p: number) => number, ncol: number) {
    let m = 0; for (const ri of ruleIdx) m += this.rules[ri].size;
    const A = new Float64Array(m * ncol), res = new Float64Array(m), rowRule = new Int32Array(m);
    let row = 0;
    for (const ri of ruleIdx) {
      const rule = this.rules[ri], nv = rule.vars.length;
      const J = new Float64Array(rule.size * nv), r = new Float64Array(rule.size);
      rule.eval(x, r, 0, J, 0);
      for (let k = 0; k < rule.size; k++, row++) {
        for (let j = 0; j < nv; j++) { const c = colOf(rule.vars[j]); if (c >= 0) A[row * ncol + c] += J[k * nv + j]; }
        // normalise: the rank test and the consistency test both work on unit rows
        // (a row with nothing left to vary keeps its raw residual: it holds or it doesn't)
        let s = 0; for (let c = 0; c < ncol; c++) s += A[row * ncol + c] ** 2;
        s = Math.sqrt(s);
        if (s > 1e-12) { for (let c = 0; c < ncol; c++) A[row * ncol + c] /= s; res[row] = r[k] / s; }
        else { for (let c = 0; c < ncol; c++) A[row * ncol + c] = 0; res[row] = r[k]; }
        rowRule[row] = ri;
      }
    }
    return { A, res, rowRule, m };
  }

  private diagnose(C: Classes, groups: ReturnType<System["groups"]>, x: Float64Array, tol: number, wantFree: boolean) {
    const report: Partial<Report> = { conflicting: [], conflictGroups: [], redundant: [], redundantBy: {} };
    const nc = C.z.length, classPinned = new Uint8Array(nc);
    let rankSum = 0;
    const deps: number[][] = []; // each dependency found: the rules in it (the dependent one first)
    const look = (ruleIdx: number[], classes: number[]) => {
      const col = new Map<number, number>(); classes.forEach((k, i) => col.set(k, i));
      const D = this.denseRows(ruleIdx, x, (p) => (C.cls[p] >= 0 ? col.get(C.cls[p]) ?? -1 : -1), classes.length);
      const q = orderedQR(D.A, D.m, classes.length, EPS_RANK);
      rankSum += q.rank;
      for (const dd of q.dep) {
        const set = new Set<number>([D.rowRule[dd.row]]);
        dd.coef.forEach((c, k) => { if (Math.abs(c) > 1e-9) set.add(D.rowRule[q.indep[k]]); });
        deps.push([...set]);
      }
      if (wantFree) { const pr = spanProjections(q); classes.forEach((k, i) => { if (pr[i] > 1 - 1e-7) classPinned[k] = 1; }); }
    };
    for (const g of groups.list) look(g.rules, g.classes);
    for (const ri of groups.fixedRules) deps.push([ri]);
    // degrees of freedom and pinned parameters
    const n = C.root.length, pinned = new Uint8Array(n);
    for (let i = 0; i < n; i++) pinned[i] = C.cls[i] < 0 || classPinned[C.cls[i]] ? 1 : 0;
    const dof = nc - rankSum;
    if (deps.length) {
      // each dependency with the links behind it; those that share a rule are explained together, the rest apart (so a
      // big sketch with a few local repeats stays quick)
      const adj = this.linkAdj(C);
      // (a constraint is all of its equations: a Join's x and y go together, and so does whatever ties each of them)
      const byTag = new Map<string, number[]>();
      this.rules.forEach((r, i) => (byTag.get(r.tag) ?? byTag.set(r.tag, []).get(r.tag)!).push(i));
      const sets = deps.map((d) => {
        let st = new Set(d);
        for (let pass = 0; pass < 4; pass++) {
          const wide = new Set<number>(); for (const ri of st) for (const k of byTag.get(this.rules[ri].tag)!) wide.add(k);
          const next = this.support([...wide], C, adj, x);
          if (next.size === st.size) break;
          st = next;
        }
        return st;
      });
      const up = deps.map((_, i) => i), f = (i: number): number => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
      const owner = new Map<string, number>();
      sets.forEach((st, i) => { for (const ri of st) { const t = this.rules[ri].tag, o = owner.get(t); if (o == null) owner.set(t, i); else up[f(i)] = f(o); } });
      const clusters = new Map<number, Set<number>>();
      sets.forEach((st, i) => { const k = f(i); const c = clusters.get(k) ?? clusters.set(k, new Set()).get(k)!; for (const ri of st) c.add(ri); });
      for (const c of clusters.values()) {
        const part = this.explain([...c], x, tol);
        // where geometry has collapsed onto itself (concentric circles' centres, a line's two ends) a rule's
        // derivatives there are flat, and the links that put it there drop out of the story: put them back. And a
        // clash among internal rules alone (an arc's own, a guard's keeping): name everything behind it
        part.conflictGroups = part.conflictGroups.map((g) => {
          const tags = new Set(g);
          for (const ri of c) if (tags.has(this.rules[ri].tag)) for (const k of this.flatLinks(ri, C, adj, x)) tags.add(this.rules[k].tag);
          return [...g].every((t) => this.internal.has(t)) ? [...new Set([...tags, ...[...c].map((ri) => this.rules[ri].tag)])] : [...tags];
        });
        part.conflicting = [...new Set(part.conflictGroups.flat())];
        report.conflicting!.push(...part.conflicting!); report.conflictGroups!.push(...part.conflictGroups!);
        report.redundant!.push(...part.redundant!); Object.assign(report.redundantBy!, part.redundantBy);
      }
      report.conflicting = [...new Set(report.conflicting)];
    }
    return { report, pinned, dof };
  }

  /** the applied links as a graph over parameters */
  private linkAdj(C: Classes) {
    const adj = new Map<number, { to: number; rule: number }[]>();
    for (const e of C.edges) {
      (adj.get(e.a) ?? adj.set(e.a, []).get(e.a)!).push({ to: e.b, rule: e.rule });
      (adj.get(e.b) ?? adj.set(e.b, []).get(e.b)!).push({ to: e.a, rule: e.rule });
    }
    return adj;
  }

  /**
   * Links joining two of a rule's parameters where the rule has gone flat in both because the geometry collapsed there
   * (two centres on top of each other: a hair's nudge and the slope is back) — not merely lined up (a horizontal line's
   * length doesn't change with its ends' heights, nudged or not).
   */
  private flatLinks(ri: number, C: Classes, adj: Map<number, { to: number; rule: number }[]>, x: Float64Array): number[] {
    const rule = this.rules[ri], nv = rule.vars.length, J = new Float64Array(rule.size * nv), r = new Float64Array(rule.size);
    rule.eval(x, r, 0, J, 0);
    const slope = (j: number) => { let m = 0; for (let k = 0; k < rule.size; k++) m = Math.max(m, Math.abs(J[k * nv + j])); return m; };
    const h = 1e-7 * Math.max(1, this.scale), xn = Float64Array.from(x), Jn = new Float64Array(J.length);
    // (a rule flat in everything at once — Parallel on a horizontal and a vertical line, at the top of its sine — is
    // held there by whatever links its parameters, collapsed or not)
    let level = true; for (let j = 0; j < nv; j++) if (slope(j) >= 1e-9) { level = false; break; }
    const flat = rule.vars.filter((p, j) => {
      if (slope(j) >= 1e-9) return false;
      if (level) return true;
      xn[p] = x[p] + h; rule.eval(xn, r, 0, Jn, 0); xn[p] = x[p];
      let m = 0; for (let k = 0; k < rule.size; k++) m = Math.max(m, Math.abs(Jn[k * nv + j]));
      return m > 1e-3;
    });
    const out: number[] = [];
    for (let i = 0; i < flat.length; i++) for (let j = i + 1; j < flat.length; j++)
      if (flat[i] !== flat[j] && C.root[flat[i]] === C.root[flat[j]]) out.push(...this.linkPath(flat[i], flat[j], adj));
    return out;
  }

  /** the links on the way from parameter p to q (they're in one tree of applied links) */
  private linkPath(p: number, q: number, adj: Map<number, { to: number; rule: number }[]>): number[] {
    if (p === q) return [];
    const prev = new Map<number, { p: number; rule: number }>([[p, { p: -1, rule: -1 }]]), queue = [p];
    for (let h = 0; h < queue.length && !prev.has(q); h++) for (const e of adj.get(queue[h]) ?? []) if (!prev.has(e.to)) { prev.set(e.to, { p: queue[h], rule: e.rule }); queue.push(e.to); }
    const out: number[] = [];
    for (let k = q; prev.has(k) && prev.get(k)!.p >= 0; k = prev.get(k)!.p) out.push(prev.get(k)!.rule);
    return out;
  }

  /**
   * Every answer squashed something (a guard): find what squashes it. Add "keep it as it was" for each, pull the rules
   * and those together as near as they'll come (from where the solve stopped), and diagnose there: the keeping can't
   * hold alongside exactly the rules that squash it.
   */
  private keepDiagnosis(x0: Float64Array, x: Float64Array, tol: number): Partial<Report> {
    const n0 = this.rules.length, added: string[] = [], kept = new Set<Guard>();
    const keep = (g: Guard) => {
      if (kept.has(g)) return; kept.add(g);
      const v = g.vars, tag = `#keep:${g.tag}`;
      if (!this.internal.has(tag)) { this.internal.add(tag); added.push(tag); }
      this.rules.push(v.length === 4 ? new Distance(tag, [v[0], v[1]], [v[2], v[3]], this.gap(g, x0)) : new Linear(tag, [v[0]], [1], x0[v[0]]));
    };
    for (const g of [...this.squashed, ...this.suspects]) keep(g);
    try {
      // (keeping one thing can push the squash onto another — a circle kept, its partner's radius goes negative — or
      // send something off to infinity instead: keep that too, and look again)
      for (let round = 0; ; round++) {
        const C = this.classes(x), groups = this.groups(C, []);
        for (const grp of groups.list) {
          const hard = grp.rules.map((i) => this.rules[i]);
          this.lm(C, grp, hard, hard.map(() => 1), hard.length, tol, 200, true);
        }
        const xx = this.expand(C), more = this.active.filter((g) => !kept.has(g) && !(this.gap(g, xx) >= g.min && this.gap(g, xx) <= this.reach));
        if (!more.length || round === 3) return this.diagnose(C, groups, xx, tol, false).report;
        more.forEach(keep);
      }
    } finally {
      this.rules.length = n0;
      for (const t of added) this.internal.delete(t);
    }
  }

  /**
   * Stuck where no contradiction shows: if it's stuck for good there (nowhere downhill), the rules still off are the
   * ones pulling against each other — with the links behind them. Tags.
   */
  private stress(C: Classes, groups: ReturnType<System["groups"]>, x: Float64Array, tol: number): string[] {
    const seeds: number[] = [];
    for (const grp of groups.list) {
      const hard = grp.rules.map((i) => this.rules[i]);
      const L = this.layout(C, grp.classes, hard, hard.map(() => 1)), A = L.A, r = new Float64Array(A.m);
      this.evalGroup(C, L, hard, C.z, r, true, this.expand(C));
      let rmax = 0, rn = 0; for (const v of r) { rmax = Math.max(rmax, Math.abs(v)); rn += v * v; }
      if (!(rmax > tol * 10)) continue;
      // (residuals are lengths and so are the parameters: a rule's derivatives are about 1, so "nowhere downhill" is
      // |Jᵀr| tiny next to |r| itself)
      const g = new Float64Array(A.n);
      for (let i = 0; i < A.m; i++) for (let k = A.ptr[i]; k < A.ptr[i + 1]; k++) g[A.cols[k]] += A.vals[k] * r[i];
      let gn = 0; for (const v of g) gn += v * v;
      if (Math.sqrt(gn) > 1e-4 * Math.sqrt(rn)) continue; // still somewhere to go: not stuck against anything
      L.rows.forEach((row, i) => { if (Math.abs(r[i]) >= 1e-3 * rmax) seeds.push(grp.rules[row.rule]); });
    }
    for (const ri of groups.fixedRules) if (this.maxResidual(ri, x) > tol * 10) seeds.push(ri);
    if (!seeds.length) return [];
    const set = this.support([...new Set(seeds)], C, this.linkAdj(C), x);
    return [...new Set([...set].map((ri) => this.rules[ri].tag))];
  }

  /**
   * The rules a dependency really involves on the original (un-merged) parameters: its own rules, plus the links that
   * tie their parameters together within each class (paths in the forest of applied links) and the rule that pinned a
   * pinned class.
   */
  private support(seedRules: number[], C: Classes, adj: Map<number, { to: number; rule: number }[]>, x: Float64Array): Set<number> {
    const set = new Set<number>(seedRules);
    const byRoot = new Map<number, Set<number>>(), needPin = new Set<number>();
    // only the parameters the rules actually depend on here (an angle between a horizontal and a vertical line doesn't
    // depend on where along them the corner is — so nothing that pins that needs explaining)
    for (const ri of seedRules) {
      const rule = this.rules[ri], nv = rule.vars.length, J = new Float64Array(rule.size * nv), r = new Float64Array(rule.size);
      rule.eval(x, r, 0, J, 0);
      const d = new Map<number, number>();
      for (let k = 0; k < rule.size; k++) {
        let norm = 0; for (let j = 0; j < nv; j++) norm += J[k * nv + j] ** 2;
        norm = Math.sqrt(norm);
        // the net pull on each class: a pinned class's pin only matters if this doesn't cancel out within it
        const net = new Map<number, number>();
        for (let j = 0; j < nv; j++) {
          d.set(rule.vars[j], Math.max(d.get(rule.vars[j]) ?? 0, Math.abs(J[k * nv + j]) / Math.max(norm, 1e-300)));
          const r0 = C.root[rule.vars[j]]; net.set(r0, (net.get(r0) ?? 0) + J[k * nv + j] / Math.max(norm, 1e-300));
        }
        for (const [r0, v] of net) if (Math.abs(v) > 1e-9) needPin.add(r0);
      }
      // (but two of its parameters made one by links are part of the story even where it's flat — circles made
      // concentric then asked to touch from outside: the links are why it can't)
      const perRoot = new Map<number, number>();
      for (const p of new Set(rule.vars)) perRoot.set(C.root[p], (perRoot.get(C.root[p]) ?? 0) + 1);
      for (const [p, w] of d) {
        if (w < 1e-9 && rule.size > 0 && d.size > 1 && perRoot.get(C.root[p])! < 2) continue;
        const r0 = C.root[p];
        (byRoot.get(r0) ?? byRoot.set(r0, new Set()).get(r0)!).add(p);
      }
    }
    for (const [r, ps] of byRoot) {
      const src = needPin.has(r) ? C.pinSrc.get(r) : undefined;
      const targets = [...ps];
      if (src) { targets.push(src.p); if (src.rule >= 0) set.add(src.rule); }
      if (targets.length < 2) continue;
      // paths from the first to each other target
      const from = targets[0], prev = new Map<number, { p: number; rule: number }>([[from, { p: -1, rule: -1 }]]), q = [from];
      for (let h = 0; h < q.length; h++) for (const e of adj.get(q[h]) ?? []) if (!prev.has(e.to)) { prev.set(e.to, { p: q[h], rule: e.rule }); q.push(e.to); }
      for (const t of targets.slice(1)) for (let k = t; prev.has(k) && prev.get(k)!.p >= 0; k = prev.get(k)!.p) set.add(prev.get(k)!.rule);
    }
    return set;
  }

  /**
   * The exact story behind a set of dependent rules (with their links), on the original parameters, taken in the order
   * the rules were made: which sets can't all hold, and — newest first — which rules only repeat the others.
   */
  private explain(ruleSet: number[], x: Float64Array, tol: number): Required<Pick<Report, "conflicting" | "conflictGroups" | "redundant" | "redundantBy">> {
    const set = new Set(ruleSet);
    const rules = [...set].sort((a, b) => a - b); // oldest first
    // columns: the free (non-fixed-geometry) parameters these rules read
    const cols = new Map<number, number>();
    for (const ri of rules) for (const p of this.rules[ri].vars) if (!this.fixedP[p] && !cols.has(p)) cols.set(p, cols.size);
    const D = this.denseRows(rules, x, (p) => cols.get(p) ?? -1, cols.size);
    const q = orderedQR(D.A, D.m, cols.size, EPS_RANK);
    const tagOf = (row: number) => this.rules[D.rowRule[row]].tag;
    const ctol = Math.max(tol * 100, 1e-8 * Math.max(1, this.scale));
    const conflictGroups: string[][] = [], conflictTags = new Set<string>(), candidates = new Set<string>();
    for (const dd of q.dep) {
      let gap = D.res[dd.row];
      dd.coef.forEach((c, k) => { gap -= c * D.res[q.indep[k]]; });
      const tags = new Set<string>([tagOf(dd.row)]);
      dd.coef.forEach((c, k) => { if (Math.abs(c) > 1e-9) tags.add(tagOf(q.indep[k])); });
      if (!(Math.abs(gap) <= ctol)) { conflictGroups.push([...tags]); for (const t of tags) conflictTags.add(t); }
      else for (const t of tags) candidates.add(t);
    }
    // redundant: newest first, drop a constraint if everything else still says just as much without it
    const tags = [...new Set(rules.map((ri) => this.rules[ri].tag))];
    const order = new Map<string, number>(); rules.forEach((ri) => order.set(this.rules[ri].tag, ri));
    const rowsOf = (keep: (t: string) => boolean) => { const rs: number[] = []; for (let i = 0; i < D.m; i++) if (keep(tagOf(i))) rs.push(i); return rs; };
    const rankOf = (rows: number[], last: number[] = []) => {
      const all = [...rows, ...last], A = new Float64Array(all.length * cols.size);
      all.forEach((row, i) => A.set(D.A.subarray(row * cols.size, (row + 1) * cols.size), i * cols.size));
      return orderedQR(A, all.length, cols.size, EPS_RANK);
    };
    const full = q.rank, removed = new Set<string>();
    const cand = tags.filter((t) => candidates.has(t) && !conflictTags.has(t) && !this.internal.has(t)).sort((a, b) => order.get(b)! - order.get(a)!);
    for (const t of cand) {
      const rows = rowsOf((u) => u !== t && !removed.has(u));
      if (rankOf(rows).rank === full) removed.add(t);
    }
    const redundantBy: Record<string, string[]> = {};
    for (const t of removed) {
      const others = rowsOf((u) => u !== t && !removed.has(u)), mine = rowsOf((u) => u === t);
      const qq = rankOf(others, mine), by = new Set<string>();
      const allRows = [...others, ...mine];
      for (const dd of qq.dep) if (dd.row >= others.length) dd.coef.forEach((c, k) => { if (Math.abs(c) > 1e-9) by.add(tagOf(allRows[qq.indep[k]])); });
      by.delete(t);
      redundantBy[t] = [...by];
    }
    return {
      conflicting: [...conflictTags], conflictGroups,
      redundant: [...removed].sort((a, b) => order.get(a)! - order.get(b)!), redundantBy,
    };
  }
}
