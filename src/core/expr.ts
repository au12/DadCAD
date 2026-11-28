// Tiny, safe expression evaluator for dimension fields.
// Supports + - * / ^ ( ), unary minus, fractions, unit suffixes (mm, cm, m, in, ", ft, deg, rad)
// and user parameters by name, e.g. "wall*2 + 1/8in".

export type Units = "mm" | "in";

const UNIT: Record<string, number> = {
  mm: 1, cm: 10, m: 1000, in: 25.4, '"': 25.4, inch: 25.4, ft: 304.8, "'": 304.8,
  deg: 1, "°": 1, rad: 180 / Math.PI,
};

const FUNCS: Record<string, (...a: number[]) => number> = {
  sqrt: Math.sqrt, abs: Math.abs, min: Math.min, max: Math.max, round: Math.round,
  floor: Math.floor, ceil: Math.ceil,
  sin: (d) => Math.sin((d * Math.PI) / 180), cos: (d) => Math.cos((d * Math.PI) / 180),
  tan: (d) => Math.tan((d * Math.PI) / 180),
};
const CONSTS: Record<string, number> = { pi: Math.PI, PI: Math.PI };

type Tok = { t: "num" | "id" | "op" | "unit"; v: string };
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

function tokenize(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      // 12, 1.5, .5, 1e-6, 2.5E+3 (an "e" counts only with digits after it)
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(s.slice(i));
      if (!m) throw new Error(`Bad number ${s.slice(i, i + 4)}`);
      out.push({ t: "num", v: m[0] }); i += m[0].length; continue;
    }
    if (c === '"' || c === "'" || c === "°") { out.push({ t: "unit", v: c }); i++; continue; }
    if (/[A-Za-z_]/.test(c)) {
      let j = i; while (j < s.length && /[A-Za-z0-9_]/.test(s[j])) j++;
      out.push({ t: "id", v: s.slice(i, j) }); i = j; continue;
    }
    if ("+-*/^(),".includes(c)) { out.push({ t: "op", v: c }); i++; continue; }
    throw new Error(`Unexpected "${c}"`);
  }
  return out;
}

/**
 * `params`: the variables' values; `dims`: which of them carry a length (written with a unit, or from one that
 * does) — those are in mm already; a plain-number variable stays a plain number, like typing it in its place.
 */
export interface EvalCtx { params?: Record<string, number>; dims?: Record<string, boolean>; units?: Units; angle?: boolean }

/** a value as it's worked out: `len` once a unit (or a variable with one) has made it a length in mm */
type Val = { v: number; len: boolean };

/**
 * Work out an expression, keeping track of what has a unit: in an inch part "2 + 1mm" is 2 in + 1 mm, and with
 * a variable w = 50 mm, "w + 1" is w + 1 in — a plain number added to a length is in the part's units, a plain
 * number it's multiplied by is just a number.
 */
export function evaluateRaw(src: string | number, ctx: EvalCtx = {}): Val {
  if (typeof src === "number") return { v: src, len: false };
  const toks = tokenize(String(src));
  let p = 0, depth = 0;
  const peek = () => toks[p];
  const scaleLen = ctx.angle ? 1 : ctx.units === "in" ? 25.4 : 1;
  const asLen = (a: Val): number => a.len ? a.v : a.v * scaleLen;
  /** two sides of a + or −, or min/max's choices: if any has a unit, the plain ones are in the part's units */
  const mix = (vals: Val[]): { vs: number[]; len: boolean } => vals.some((x) => x.len) ? { vs: vals.map(asLen), len: true } : { vs: vals.map((x) => x.v), len: false };

  function primary(): Val {
    const t = toks[p++];
    if (!t) throw new Error("Incomplete expression");
    if (t.t === "num") {
      const n = parseFloat(t.v);
      if (Number.isNaN(n)) throw new Error(`Bad number ${t.v}`);
      return { v: n, len: false };
    }
    if (t.t === "op" && t.v === "(") {
      if (++depth > 100) throw new Error("Too many brackets");
      const v = expr(); expect(")"); depth--; return v;
    }
    if (t.t === "op" && t.v === "-") { const f = factor(); return { v: -f.v, len: f.len }; }
    if (t.t === "op" && t.v === "+") return factor();
    if (t.t === "id") {
      if (has(FUNCS, t.v) && peek()?.v === "(") {
        if (++depth > 100) throw new Error("Too many brackets");
        p++; const args: Val[] = [];
        if (peek()?.v !== ")") { args.push(expr()); while (peek()?.v === ",") { p++; args.push(expr()); } }
        expect(")"); depth--;
        if (!args.length) throw new Error(`${t.v}( ) needs a value`);
        if (t.v === "min" || t.v === "max") { const m = mix(args); return { v: FUNCS[t.v](...m.vs), len: m.len }; }
        if (t.v === "sin" || t.v === "cos" || t.v === "tan") return { v: FUNCS[t.v](args[0].v), len: false };
        return { v: FUNCS[t.v](...args.map((a) => a.v)), len: args[0].len };
      }
      // a variable wins over a built-in name (one called "pi" is that variable)
      if (ctx.params && has(ctx.params, t.v)) return { v: ctx.params[t.v], len: ctx.dims ? !!ctx.dims[t.v] : true };
      if (has(CONSTS, t.v)) return { v: CONSTS[t.v], len: false };
      throw new Error(`Unknown name "${t.v}"`);
    }
    throw new Error(`Unexpected "${t.v}"`);
  }
  function factor(): Val {
    const b = primary();
    if (peek()?.v === "^") { p++; const e = factor(); return { v: Math.pow(b.v, e.v), len: b.len }; }
    return b;
  }
  function term(): Val {
    let v = factor();
    for (;;) {
      const t = peek();
      if (t?.v === "*") { p++; const r = factor(); v = { v: v.v * r.v, len: v.len || r.len }; }
      else if (t?.v === "/") { p++; const r = factor(); v = { v: v.v / r.v, len: v.len !== r.len ? v.len : false }; }
      // a unit applies to what's before it in the term, so "3/8in" means (3/8) inch; "1in*2" is 2 in
      else if (t && (t.t === "unit" || (t.t === "id" && has(UNIT, t.v)))) { p++; v = { v: v.v * UNIT[t.v], len: true }; }
      else break;
    }
    return v;
  }
  function expr(): Val {
    let v = term();
    for (;;) {
      const t = peek();
      if (t?.v === "+" || t?.v === "-") {
        p++; const r = term(), m = mix([v, r]);
        v = { v: t.v === "+" ? m.vs[0] + m.vs[1] : m.vs[0] - m.vs[1], len: m.len };
      } else break;
    }
    return v;
  }
  function expect(c: string) { if (toks[p]?.v !== c) throw new Error(`Expected ${c}`); p++; }

  const v = expr();
  if (p < toks.length) throw new Error(`Unexpected "${toks[p].v}"`);
  if (!Number.isFinite(v.v)) throw new Error("Not a number");
  return v;
}

export function evaluate(src: string | number, ctx: EvalCtx = {}): number {
  if (typeof src === "number") return src;
  const r = evaluateRaw(src, ctx);
  // values without any explicit unit are in the part's units
  return r.len ? r.v : r.v * (ctx.angle ? 1 : ctx.units === "in" ? 25.4 : 1);
}

/**
 * The variables worked out, in whatever order they're listed (one can use another defined below it). One that
 * can't be worked out — a typo, or going round in a circle — is left out, and says why in `errors`.
 */
export function paramCtx(list: { name: string; expr: string }[], units: Units): EvalCtx & { errors: Record<string, string> } {
  const params: Record<string, number> = {}, dims: Record<string, boolean> = {}, errors: Record<string, string> = {};
  let todo = list.filter((p) => p.name);
  for (let pass = 0; todo.length && pass <= list.length; pass++) {
    const left: typeof todo = [];
    for (const p of todo) {
      try { const r = evaluateRaw(p.expr, { params, dims, units }); params[p.name] = r.v; dims[p.name] = r.len; delete errors[p.name]; }
      catch (e: any) { errors[p.name] = e?.message ?? String(e); left.push(p); }
    }
    if (left.length === todo.length) break;
    todo = left;
  }
  for (const p of todo) if (/^Unknown name "(.*)"$/.test(errors[p.name] ?? "") && todo.some((q) => errors[p.name] === `Unknown name "${q.name}"`)) errors[p.name] = "It goes round in a circle with another variable";
  return { params, dims, units, errors };
}

export function tryEvaluate(src: string | number, ctx: EvalCtx = {}): number | null {
  try { return evaluate(src, ctx); } catch { return null; }
}

/** Format a mm value in display units. */
export function fmt(mm: number, units: Units = "mm", digits?: number): string {
  if (units === "in") {
    const v = mm / 25.4;
    return trimNum(v, digits ?? 3) + " in";
  }
  return trimNum(mm, digits ?? 2) + " mm";
}
export function fmtBare(mm: number, units: Units = "mm", digits?: number): string {
  return units === "in" ? trimNum(mm / 25.4, digits ?? 4) : trimNum(mm, digits ?? 3);
}
export function trimNum(v: number, digits = 3): string {
  const s = v.toFixed(digits);
  const t = s.includes(".") ? s.replace(/\.?0+$/, "") : s;
  return t === "-0" ? "0" : t; // (a hair under zero rounds to nothing: "0", never "-0")
}

/**
 * A turn past a full circle is the same turn: rotations stay within ±360° — 370° is 10°, −370° is −10°, and a whole
 * turn either way is 0°.
 */
export function wrapDeg(v: number): number {
  const w = v % 360;
  return Math.abs(w) < 1e-9 ? 0 : +w.toFixed(6);
}
/** a typed rotation, wrapped the same way when it's a plain number or sum; one with a name in it is kept as written */
export function wrapTurn(src: string): string {
  const s = src.trim();
  if (!s || /[a-z_]/i.test(s.replace(/(?<![a-z_])(deg|rad)(?![a-z_0-9])|°/gi, ""))) return src;
  let v: number;
  try { v = evaluate(s, { angle: true }); } catch { return src; }
  if (!Number.isFinite(v) || (v > -360 && v < 360)) return src;
  return trimNum(wrapDeg(v), 4);
}
