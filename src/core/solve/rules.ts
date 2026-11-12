// The equations the sketch solver knows. Each rule reads a few of the system's parameters (point coordinates, radii,
// curve parameters) and gives one or more residuals — zero when it holds — and their derivatives.
//
// Adding a kind of constraint means adding a class here: list the parameters it reads in `vars`, say how many
// equations it has in `size`, and write `eval`. Exact derivatives are best (and are checked against finite differences
// for every rule in tests/solver.test.ts); a rule that would rather not can extend NumericRule and only compute its
// residuals. Residuals are in lengths (mm): angle-like rules multiply by a fixed length `scale` so that "how far off"
// means the same thing for every rule, which is what the tolerance and the rank tests compare against.
import { spanBeziers, type Bez } from "../spline";

export interface Rule {
  /** what it belongs to, for diagnosis: a constraint id, or an internal tag (an arc's own rules: "arc7#rules") */
  tag: string;
  /** the parameters it reads, by index (one may appear more than once) */
  vars: number[];
  /** how many equations */
  size: number;
  /**
   * An equation simple enough to solve exactly by elimination: x[b] = x[a] + offset, or x[a] = value. The system uses
   * this to merge or pin parameters before any iteration (eval still has to work: diagnosis uses it).
   */
  link?: { a: number; b: number; offset: number } | { a: number; value: number };
  /**
   * Pairs of points ([ax, ay, bx, by]) that must stay apart for the rule to mean anything — a line it takes a direction
   * from. If other rules join such a pair for good (both ends of the line made one point), this rule can't hold, and
   * the diagnosis says so, naming the rules that joined them.
   */
  needs?: number[][];
  /** residuals into r[ro..ro+size); if J is given, ∂r_k/∂x[vars[j]] into J[jo + k·vars.length + j] */
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number): void;
}

const TAU = 2 * Math.PI;
/** an angle brought into (−π, π] */
export const wrap = (a: number) => a - TAU * Math.round(a / TAU);
/** below this, a length counts as zero (a degenerate line, a point on a centre) */
const TINY = 1e-12;

// ------------------------------------------------------------------------------------------------- base classes

/** a rule that only computes residuals: derivatives by central differences (good to ~1e-8 relative) */
export abstract class NumericRule implements Rule {
  abstract tag: string; abstract vars: number[]; abstract size: number;
  protected abstract residuals(x: Float64Array, r: Float64Array, ro: number): void;
  private rp = new Float64Array(0); private rm = new Float64Array(0);
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    this.residuals(x, r, ro);
    if (!J) return;
    const n = this.vars.length, m = this.size;
    if (this.rp.length !== m) { this.rp = new Float64Array(m); this.rm = new Float64Array(m); }
    const done = new Map<number, number>(); // a parameter listed twice gets its derivative once, on its first slot
    for (let j = 0; j < n; j++) {
      const v = this.vars[j];
      if (done.has(v)) { for (let k = 0; k < m; k++) J[jo + k * n + j] = 0; continue; }
      done.set(v, j);
      const x0 = x[v], h = 1e-6 * Math.max(1, Math.abs(x0));
      x[v] = x0 + h; this.residuals(x, this.rp, 0);
      x[v] = x0 - h; this.residuals(x, this.rm, 0);
      x[v] = x0;
      for (let k = 0; k < m; k++) J[jo + k * n + j] = (this.rp[k] - this.rm[k]) / (2 * h);
    }
  }
}

// ------------------------------------------------------------------------------------------------- linear rules

/** x[a] = value (Lock, a dimension's value on a radius, a drag target) */
export class Pin implements Rule {
  size = 1; vars: number[]; link: { a: number; value: number };
  constructor(public tag: string, a: number, public value: number) { this.vars = [a]; this.link = { a, value }; }
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    r[ro] = x[this.vars[0]] - this.value;
    if (J) J[jo] = 1;
  }
}

/** x[b] = x[a] + offset (Coincident, Horizontal, Vertical, Concentric, equal radii, horizontal / vertical distances) */
export class Link implements Rule {
  size = 1; vars: number[]; link: { a: number; b: number; offset: number };
  constructor(public tag: string, a: number, b: number, public offset = 0) { this.vars = [a, b]; this.link = { a, b, offset }; }
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    r[ro] = x[this.vars[1]] - x[this.vars[0]] - this.offset;
    if (J) { J[jo] = -1; J[jo + 1] = 1; }
  }
}

/** Σ coef[j]·x[vars[j]] = value (a midpoint, a point midway between two others) */
export class Linear implements Rule {
  size = 1;
  constructor(public tag: string, public vars: number[], public coef: number[], public value = 0) {}
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    let s = -this.value;
    for (let j = 0; j < this.vars.length; j++) s += this.coef[j] * x[this.vars[j]];
    r[ro] = s;
    if (J) for (let j = 0; j < this.vars.length; j++) J[jo + j] = this.coef[j];
  }
}

// ------------------------------------------------------------------------------------------------- distances

/** |p − q| = d */
export class Distance implements Rule {
  size = 1; vars: number[];
  constructor(public tag: string, p: [number, number], q: [number, number], public d: number) { this.vars = [p[0], p[1], q[0], q[1]]; }
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    const v = this.vars, dx = x[v[0]] - x[v[2]], dy = x[v[1]] - x[v[3]], L = Math.hypot(dx, dy);
    r[ro] = L - this.d;
    if (!J) return;
    const ux = L > TINY ? dx / L : 0, uy = L > TINY ? dy / L : 0;
    J[jo] = ux; J[jo + 1] = uy; J[jo + 2] = -ux; J[jo + 3] = -uy;
  }
}

/** |u| = |v| for two lines a→b and c→d */
export class EqualLength implements Rule {
  size = 1; vars: number[];
  constructor(public tag: string, a: [number, number], b: [number, number], c: [number, number], d: [number, number]) { this.vars = [a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]]; }
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    const v = this.vars;
    const ux = x[v[2]] - x[v[0]], uy = x[v[3]] - x[v[1]], vx = x[v[6]] - x[v[4]], vy = x[v[7]] - x[v[5]];
    const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
    r[ro] = lu - lv;
    if (!J) return;
    const a = lu > TINY ? 1 / lu : 0, b = lv > TINY ? 1 / lv : 0;
    J[jo] = -ux * a; J[jo + 1] = -uy * a; J[jo + 2] = ux * a; J[jo + 3] = uy * a;
    J[jo + 4] = vx * b; J[jo + 5] = vy * b; J[jo + 6] = -vx * b; J[jo + 7] = -vy * b;
  }
}

/**
 * The distance of point p from the line through a and b, signed (+ to the left of a→b) or not, equals d. Signed with
 * d = 0 is "p on the line"; unsigned is a distance dimension (and a line tangent to a circle, with p its centre and d
 * its radius — see TangentLine).
 */
export class LineDistance implements Rule {
  size = 1; vars: number[]; needs: number[][];
  constructor(public tag: string, p: [number, number], a: [number, number], b: [number, number], public d: number, public signed: boolean) {
    this.vars = [p[0], p[1], a[0], a[1], b[0], b[1]];
    this.needs = [[a[0], a[1], b[0], b[1]]];
  }
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    const g = lineDist(x, this.vars, 0, 2, 4, J ? G6 : null);
    const sg = this.signed || g >= 0 ? 1 : -1;
    r[ro] = sg * g - this.d;
    if (J) for (let j = 0; j < 6; j++) J[jo + j] = sg * G6[j];
  }
}
const G6 = new Float64Array(6);
/**
 * Signed distance of point (x[v[p]], x[v[p+1]]) from the line through a→b, and (into g, if given) its derivatives
 * w.r.t. [p, a, b] in that order (6 numbers).
 */
function lineDist(x: Float64Array, v: number[], p: number, a: number, b: number, g: Float64Array | null): number {
  return lineDistAt(x[v[p]], x[v[p + 1]], x[v[a]], x[v[a + 1]], x[v[b]], x[v[b + 1]], g);
}
/** signed distance of (px, py) from the line through a→b; derivatives w.r.t. [p, a, b] into g */
export function lineDistAt(px: number, py: number, ax: number, ay: number, bx: number, by: number, g: Float64Array | null): number {
  const ux = bx - ax, uy = by - ay, wx = px - ax, wy = py - ay;
  const L = Math.hypot(ux, uy);
  if (L < TINY) { const d = Math.hypot(wx, wy); if (g) g.fill(0); return d; }
  const cr = ux * wy - uy * wx, s = cr / L;
  if (g) {
    // ∂s/∂u = (w_y, −w_x)/L − cr·u/L³ ; ∂s/∂w = (−u_y, u_x)/L
    const L3 = L * L * L;
    const dux = wy / L - (cr * ux) / L3, duy = -wx / L - (cr * uy) / L3;
    const dwx = -uy / L, dwy = ux / L;
    g[0] = dwx; g[1] = dwy;                         // p
    g[2] = -dux - dwx; g[3] = -duy - dwy;           // a (in u and in w)
    g[4] = dux; g[5] = duy;                         // b
  }
  return s;
}

/** |p − c| = r: p on a circle (or an arc's circle, or an arc's own end points) */
export class OnCircle implements Rule {
  size = 1; vars: number[];
  constructor(public tag: string, p: [number, number], c: [number, number], rad: number) { this.vars = [p[0], p[1], c[0], c[1], rad]; }
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    const v = this.vars, dx = x[v[0]] - x[v[2]], dy = x[v[1]] - x[v[3]], L = Math.hypot(dx, dy);
    r[ro] = L - x[v[4]];
    if (!J) return;
    const ux = L > TINY ? dx / L : 0, uy = L > TINY ? dy / L : 0;
    J[jo] = ux; J[jo + 1] = uy; J[jo + 2] = -ux; J[jo + 3] = -uy; J[jo + 4] = -1;
  }
}

// ------------------------------------------------------------------------------------------------- directions

/**
 * φ, the angle from direction u (a→b) to direction v (c→d), and its derivatives w.r.t. [a, b, c, d] (8 numbers):
 * ∂φ/∂u = (u_y, −u_x)/|u|², ∂φ/∂v = (−v_y, v_x)/|v|².
 */
function angleBetween(x: Float64Array, v: number[], g: Float64Array | null): { phi: number; lu: number; lv: number } {
  const ux = x[v[2]] - x[v[0]], uy = x[v[3]] - x[v[1]], vx = x[v[6]] - x[v[4]], vy = x[v[7]] - x[v[5]];
  const lu2 = ux * ux + uy * uy, lv2 = vx * vx + vy * vy;
  const phi = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  if (g) {
    const a = lu2 > TINY * TINY ? 1 / lu2 : 0, b = lv2 > TINY * TINY ? 1 / lv2 : 0;
    const dux = uy * a, duy = -ux * a, dvx = -vy * b, dvy = vx * b;
    g[0] = -dux; g[1] = -duy; g[2] = dux; g[3] = duy; g[4] = -dvx; g[5] = -dvy; g[6] = dvx; g[7] = dvy;
  }
  return { phi, lu: Math.sqrt(lu2), lv: Math.sqrt(lv2) };
}
const G8 = new Float64Array(8);

/** two lines parallel (either way round): scale·sin φ = 0 */
export class Parallel implements Rule {
  size = 1; vars: number[]; needs: number[][];
  constructor(public tag: string, a: [number, number], b: [number, number], c: [number, number], d: [number, number], public scale: number) { this.vars = [a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]]; const v = this.vars; this.needs = [v.slice(0, 4), v.slice(4, 8)]; }
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    const { phi } = angleBetween(x, this.vars, J ? G8 : null);
    r[ro] = this.scale * Math.sin(phi);
    if (J) { const k = this.scale * Math.cos(phi); for (let j = 0; j < 8; j++) J[jo + j] = k * G8[j]; }
  }
}

/** two lines at right angles: scale·cos φ = 0 */
export class Perpendicular implements Rule {
  size = 1; vars: number[]; needs: number[][];
  constructor(public tag: string, a: [number, number], b: [number, number], c: [number, number], d: [number, number], public scale: number) { this.vars = [a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]]; const v = this.vars; this.needs = [v.slice(0, 4), v.slice(4, 8)]; }
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    const { phi } = angleBetween(x, this.vars, J ? G8 : null);
    r[ro] = this.scale * Math.cos(phi);
    if (J) { const k = -this.scale * Math.sin(phi); for (let j = 0; j < 8; j++) J[jo + j] = k * G8[j]; }
  }
}

/** the angle from line a→b to line c→d is θ (radians, signed: anticlockwise positive) */
export class Angle implements Rule {
  size = 1; vars: number[]; needs: number[][];
  constructor(public tag: string, a: [number, number], b: [number, number], c: [number, number], d: [number, number], public theta: number, public scale: number) { this.vars = [a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]]; const v = this.vars; this.needs = [v.slice(0, 4), v.slice(4, 8)]; }
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    const { phi } = angleBetween(x, this.vars, J ? G8 : null);
    r[ro] = this.scale * wrap(phi - this.theta);
    if (J) for (let j = 0; j < 8; j++) J[jo + j] = this.scale * G8[j];
  }
}

// ------------------------------------------------------------------------------------------------- tangency

/** a line (through a and b) tangent to a circle (centre c, radius r): |distance of c from the line| = r */
export class TangentLine implements Rule {
  size = 1; vars: number[]; needs: number[][];
  constructor(public tag: string, a: [number, number], b: [number, number], c: [number, number], rad: number) { this.vars = [c[0], c[1], a[0], a[1], b[0], b[1], rad]; this.needs = [[a[0], a[1], b[0], b[1]]]; }
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    const g = lineDist(x, this.vars, 0, 2, 4, J ? G6 : null);
    const sg = g >= 0 ? 1 : -1;
    r[ro] = sg * g - x[this.vars[6]];
    if (J) { for (let j = 0; j < 6; j++) J[jo + j] = sg * G6[j]; J[jo + 6] = -1; }
  }
}

/** two circles tangent: centres r1 + r2 apart (outside each other) or |r1 − r2| apart (one inside the other) */
export class TangentCircles implements Rule {
  size = 1; vars: number[];
  constructor(public tag: string, c1: [number, number], r1: number, c2: [number, number], r2: number, public internal: boolean) { this.vars = [c1[0], c1[1], r1, c2[0], c2[1], r2]; }
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    const v = this.vars, dx = x[v[0]] - x[v[3]], dy = x[v[1]] - x[v[4]], L = Math.hypot(dx, dy), r1 = x[v[2]], r2 = x[v[5]];
    const sd = r1 - r2 >= 0 ? 1 : -1;
    r[ro] = this.internal ? L - sd * (r1 - r2) : L - r1 - r2;
    if (!J) return;
    const ux = L > TINY ? dx / L : 0, uy = L > TINY ? dy / L : 0;
    J[jo] = ux; J[jo + 1] = uy; J[jo + 3] = -ux; J[jo + 4] = -uy;
    if (this.internal) { J[jo + 2] = -sd; J[jo + 5] = sd; } else { J[jo + 2] = -1; J[jo + 5] = -1; }
  }
}

/** a curve's direction at a point: a line's (a→b), or an arc's anticlockwise tangent at p (perpendicular to p − c) */
export type TangentDef = { kind: "line"; a: [number, number]; b: [number, number] } | { kind: "arc"; c: [number, number]; p: [number, number] };

/**
 * Two curves meeting at a shared end point leave it in directions θ apart (0: smoothly on, π: doubling back), as
 * scale·wrap(φ − θ) = 0 for the angle φ from the first curve's direction to the second's. One equation, so a tangent
 * join adds exactly one constraint (no repeated equations at the shared point).
 */
export class TangentAt implements Rule {
  size = 1; vars: number[];
  constructor(public tag: string, t1: TangentDef, t2: TangentDef, public theta: number, public scale: number) {
    const vs = (t: TangentDef) => (t.kind === "line" ? [t.a[0], t.a[1], t.b[0], t.b[1]] : [t.c[0], t.c[1], t.p[0], t.p[1]]);
    this.kinds = [t1.kind, t2.kind];
    this.vars = [...vs(t1), ...vs(t2)];
    // a line's direction, or an arc's (its end must be off its centre)
    this.needs = [vs(t1), vs(t2)];
  }
  needs: number[][];
  private kinds: ["line" | "arc", "line" | "arc"];
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    const v = this.vars;
    // each direction t, and ∂t/∂(its four parameters) as a 2×4 matrix
    const dir = (k: number, o: number): [number, number] => {
      if (this.kinds[k] === "line") return [x[v[o + 2]] - x[v[o]], x[v[o + 3]] - x[v[o + 1]]];
      return [-(x[v[o + 3]] - x[v[o + 1]]), x[v[o + 2]] - x[v[o]]]; // R90·(p − c)
    };
    const t1 = dir(0, 0), t2 = dir(1, 4);
    const l1 = t1[0] * t1[0] + t1[1] * t1[1], l2 = t2[0] * t2[0] + t2[1] * t2[1];
    const phi = Math.atan2(t1[0] * t2[1] - t1[1] * t2[0], t1[0] * t2[0] + t1[1] * t2[1]);
    r[ro] = this.scale * wrap(phi - this.theta);
    if (!J) return;
    const a = l1 > TINY * TINY ? 1 / l1 : 0, b = l2 > TINY * TINY ? 1 / l2 : 0;
    const g1: [number, number] = [t1[1] * a, -t1[0] * a], g2: [number, number] = [-t2[1] * b, t2[0] * b]; // ∂φ/∂t1, ∂φ/∂t2
    const put = (k: number, o: number, g: [number, number]) => {
      const s = this.scale;
      if (this.kinds[k] === "line") { // t = b − a
        J[jo + o] = -s * g[0]; J[jo + o + 1] = -s * g[1]; J[jo + o + 2] = s * g[0]; J[jo + o + 3] = s * g[1];
      } else { // t = (−(p_y − c_y), p_x − c_x): ∂t/∂p_x = (0, 1), ∂t/∂p_y = (−1, 0); c the opposite
        J[jo + o + 2] = s * g[1]; J[jo + o + 3] = -s * g[0]; J[jo + o] = -s * g[1]; J[jo + o + 1] = s * g[0];
      }
    };
    put(0, 0, g1); put(1, 4, g2);
  }
}

// ------------------------------------------------------------------------------------------------- mirroring

/** p1 and p2 mirrored across the line a→b, part 1: their midpoint lies on the line */
export class MirrorMid implements Rule {
  size = 1; vars: number[]; needs: number[][];
  constructor(public tag: string, p1: [number, number], p2: [number, number], a: [number, number], b: [number, number]) { this.vars = [p1[0], p1[1], p2[0], p2[1], a[0], a[1], b[0], b[1]]; this.needs = [[a[0], a[1], b[0], b[1]]]; }
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    const v = this.vars;
    r[ro] = lineDistAt((x[v[0]] + x[v[2]]) / 2, (x[v[1]] + x[v[3]]) / 2, x[v[4]], x[v[5]], x[v[6]], x[v[7]], J ? G6 : null);
    if (!J) return;
    J[jo] = G6[0] / 2; J[jo + 1] = G6[1] / 2; J[jo + 2] = G6[0] / 2; J[jo + 3] = G6[1] / 2;
    J[jo + 4] = G6[2]; J[jo + 5] = G6[3]; J[jo + 6] = G6[4]; J[jo + 7] = G6[5];
  }
}

/** p1 and p2 mirrored across the line a→b, part 2: the segment between them is square to the line, (p2 − p1)·u/|u| = 0 */
export class MirrorSquare implements Rule {
  size = 1; vars: number[]; needs: number[][];
  constructor(public tag: string, p1: [number, number], p2: [number, number], a: [number, number], b: [number, number]) { this.vars = [p1[0], p1[1], p2[0], p2[1], a[0], a[1], b[0], b[1]]; this.needs = [[a[0], a[1], b[0], b[1]]]; }
  eval(x: Float64Array, r: Float64Array, ro: number, J: Float64Array | null, jo: number) {
    const v = this.vars;
    const wx = x[v[2]] - x[v[0]], wy = x[v[3]] - x[v[1]], ux = x[v[6]] - x[v[4]], uy = x[v[7]] - x[v[5]];
    const L = Math.hypot(ux, uy), dot = wx * ux + wy * uy;
    if (L < TINY) { r[ro] = 0; if (J) for (let j = 0; j < 8; j++) J[jo + j] = 0; return; }
    r[ro] = dot / L;
    if (!J) return;
    // ∂/∂w = u/L ; ∂/∂u = w/L − dot·u/L³
    const L3 = L * L * L, gux = wx / L - (dot * ux) / L3, guy = wy / L - (dot * uy) / L3;
    J[jo] = -ux / L; J[jo + 1] = -uy / L; J[jo + 2] = ux / L; J[jo + 3] = uy / L;
    J[jo + 4] = -gux; J[jo + 5] = -guy; J[jo + 6] = gux; J[jo + 7] = guy;
  }
}

// ------------------------------------------------------------------------------------------------- arcs and splines

/** p at the middle of an arc (centre c, ends s → e anticlockwise, radius rad): p = c + rad·(direction halfway round) */
export class ArcMidpoint extends NumericRule {
  size = 2; vars: number[];
  constructor(public tag: string, p: [number, number], c: [number, number], s: [number, number], e: [number, number], rad: number) {
    super(); this.vars = [p[0], p[1], c[0], c[1], s[0], s[1], e[0], e[1], rad];
  }
  protected residuals(x: Float64Array, r: Float64Array, ro: number) {
    const v = this.vars, cx = x[v[2]], cy = x[v[3]];
    const a0 = Math.atan2(x[v[5]] - cy, x[v[4]] - cx), a1 = Math.atan2(x[v[7]] - cy, x[v[6]] - cx);
    let sweep = a1 - a0; while (sweep <= 0) sweep += TAU; while (sweep > TAU) sweep -= TAU;
    const m = a0 + sweep / 2, R = x[v[8]];
    r[ro] = x[v[0]] - (cx + R * Math.cos(m)); r[ro + 1] = x[v[1]] - (cy + R * Math.sin(m));
  }
}

/**
 * A point on a spline: p = S(t) for its own curve parameter t (a parameter of the system, found by the solve), where S
 * is the sketch's centripetal Catmull–Rom curve through `pts` (the same curve that's drawn and built). t runs 0…1
 * along the whole curve; on a closed one it wraps round.
 */
export class OnSpline extends NumericRule {
  size = 2; vars: number[];
  private n: number;
  /**
   * `u`: where along the curve, as t × `span` (t 0…1 over the whole spline, `span` about its length) — a length, so
   * sliding along the curve costs about what moving a point does, and the solver weighs the two alike
   */
  constructor(public tag: string, p: [number, number], u: number, pts: [number, number][], public closed: boolean, public span = 1, public cp = false) {
    super(); this.n = pts.length; this.vars = [p[0], p[1], u, ...pts.flat()];
  }
  protected residuals(x: Float64Array, r: Float64Array, ro: number) {
    const v = this.vars, pts: [number, number][] = [];
    for (let i = 0; i < this.n; i++) pts.push([x[v[3 + 2 * i]], x[v[4 + 2 * i]]]);
    const q = splinePoint(spanBeziers(pts, this.closed, this.cp), x[v[2]] / this.span, this.closed);
    r[ro] = x[v[0]] - q[0]; r[ro + 1] = x[v[1]] - q[1];
  }
}

/**
 * A point on an ellipse (centre c, `a` the end of one axis, the other half-axis |b − c| square to it): in the
 * ellipse's own axes (x along c→a, y square to it) (x/A)² + (y/B)² = 1. The residual is that, minus one, times
 * √(A·B) — about how far off the curve the point is, in mm.
 */
export class OnEllipse extends NumericRule {
  size = 1; vars: number[];
  constructor(public tag: string, p: [number, number], c: [number, number], a: [number, number], b: [number, number]) {
    super(); this.vars = [p[0], p[1], c[0], c[1], a[0], a[1], b[0], b[1]];
  }
  protected residuals(x: Float64Array, r: Float64Array, ro: number) {
    const v = this.vars, cx = x[v[2]], cy = x[v[3]];
    const ax = x[v[4]] - cx, ay = x[v[5]] - cy, A = Math.hypot(ax, ay) || TINY, B = Math.hypot(x[v[6]] - cx, x[v[7]] - cy) || TINY;
    const dx = x[v[0]] - cx, dy = x[v[1]] - cy;
    const u = (dx * ax + dy * ay) / A, w = (-dx * ay + dy * ax) / A;
    r[ro] = (Math.hypot(u / A, w / B) - 1) * Math.sqrt(A * B);
  }
}
/** S(t) on Bézier spans (t 0…1 over all of them; wrapping round when closed, held at the ends when not) */
export function splinePoint(bs: Bez[], t: number, closed: boolean): [number, number] {
  const n = bs.length; if (!n) return [NaN, NaN];
  let s = closed ? (t - Math.floor(t)) * n : Math.min(n, Math.max(0, t * n));
  let i = Math.min(n - 1, Math.floor(s)); s -= i;
  if (closed && i < 0) i += n;
  const b = bs[i], u = s, w = 1 - u, A = w * w * w, B = 3 * w * w * u, C = 3 * w * u * u, D = u * u * u;
  return [A * b[0][0] + B * b[1][0] + C * b[2][0] + D * b[3][0], A * b[0][1] + B * b[1][1] + C * b[2][1] + D * b[3][1]];
}
