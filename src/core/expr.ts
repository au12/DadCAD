// Tiny, safe expression evaluator for dimension fields.
// Supports + - * / ^ ( ), unary minus, fractions (1/8, 1 1/2), unit suffixes (mm, cm, m, um, in, ", thou, ft, deg, rad), feet
// and inches (5' 6"), a comma for the decimals, and user parameters by name, e.g. "wall*2 + 1/8in".

export type Units = "mm" | "in";

const UNIT: Record<string, number> = {
  mm: 1, cm: 10, m: 1000, um: 0.001, in: 25.4, '"': 25.4, inch: 25.4, inches: 25.4, thou: 0.0254, ft: 304.8, "'": 304.8, foot: 304.8, feet: 304.8,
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

/** the unit a word stands for, however it's written (MM, In) */
const unitOf = (w: string): string | null => (has(UNIT, w) ? w : has(UNIT, w.toLowerCase()) ? w.toLowerCase() : null);
const FEET = new Set(["ft", "'", "foot", "feet"]);
/** the signs a phone or a word processor puts in for the ones on a keyboard: curly quotes, a real minus, × and ÷, ½ */
const PLAIN: Record<string, string> = { "\u201c": '"', "\u201d": '"', "\u2033": '"', "\u2018": "'", "\u2019": "'", "\u2032": "'", "\u2212": "-", "\u2013": "-", "\u00d7": "*", "\u00b7": "*", "\u00f7": "/", "\u2044": "/", "\u00bd": " 1/2", "\u00bc": " 1/4", "\u00be": " 3/4", "\u215b": " 1/8", "\u215c": " 3/8", "\u215d": " 5/8", "\u215e": " 7/8", "\u00b5": "u", "\u03bc": "u", "\u00a0": " ", "\u202f": " " };
function plain(s: string): string {
  if (/[^\x20-\x7e°]/.test(s)) s = s.replace(/[^\x20-\x7e]/g, (c) => PLAIN[c] ?? c);
  // 1,5 is one and a half in most of Europe; 1,500 could be either, so it's asked about, not guessed. (In min(1,5) a comma parts two values)
  if (/\d,\d/.test(s) && !/[A-Za-z_]\w*\s*\(/.test(s)) { if (/\d,\d{3}(?!\d)/.test(s)) throw new Error("Write it without the comma: 1.5, or 1500"); s = s.replace(/(\d),(?=\d)/g, "$1."); }
  return s;
}

function tokenize(raw: string): Tok[] {
  const s = plain(raw);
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
export interface EvalCtx { params?: Record<string, number>; /** (how many lengths are multiplied in it: true or 1 a size, 2 an area) */ dims?: Record<string, boolean | number>; units?: Units; angle?: boolean }

/** a value as it's worked out: `len` how many lengths (in mm) are multiplied in it — none in a plain number, one in a size, two in an area */
type Val = { v: number; len: number };

/**
 * Work out an expression, keeping track of what has a unit: in an inch part "2 + 1mm" is 2 in + 1 mm, and with
 * a variable w = 50 mm, "w + 1" is w + 1 in — a plain number added to a length is in the part's units, a plain
 * number it's multiplied by is just a number. Three lengths as w * h / d are a length again (in an inch part that came out 25.4 times too
 * big until v0.28), and sqrt(w^2 + 1) adds one square inch.
 */
export function evaluateRaw(src: string | number, ctx: EvalCtx = {}): Val {
  if (typeof src === "number") return { v: src, len: 0 };
  const toks = tokenize(String(src));
  let p = 0, depth = 0;
  const peek = () => toks[p];
  const scaleLen = ctx.angle ? 1 : ctx.units === "in" ? 25.4 : 1;
  /** two sides of a + or −, or min/max's choices: if any has a unit, the plain ones are in the part's units */
  const mix = (vals: Val[]): { vs: number[]; len: number } => { const len = Math.max(0, ...vals.map((x) => x.len)); return { vs: vals.map((x) => (len > 0 && !(x.len > 0) ? x.v * scaleLen ** len : x.v)), len }; };
  const whole = (t?: Tok) => t?.t === "num" && /^\d+$/.test(t.v);

  function primary(): Val {
    const t = toks[p++];
    if (!t) throw new Error("Incomplete expression");
    if (t.t === "num") {
      const n = parseFloat(t.v);
      if (Number.isNaN(n)) throw new Error(`Bad number ${t.v}`);
      // 1 1/2 is one and a half
      if (whole(t) && whole(toks[p]) && toks[p + 1]?.v === "/" && whole(toks[p + 2])) { const f = +toks[p].v / +toks[p + 2].v; p += 3; return { v: n + f, len: 0 }; }
      return { v: n, len: 0 };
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
        if (t.v === "sin" || t.v === "cos" || t.v === "tan") return { v: FUNCS[t.v](args[0].v), len: 0 };
        return { v: FUNCS[t.v](...args.map((a) => a.v)), len: t.v === "sqrt" ? args[0].len / 2 : args[0].len };
      }
      // a variable wins over a built-in name (one called "pi" is that variable)
      if (ctx.params && has(ctx.params, t.v)) return { v: ctx.params[t.v], len: ctx.dims ? Number(ctx.dims[t.v] ?? 0) : 1 };
      if (has(CONSTS, t.v)) return { v: CONSTS[t.v], len: 0 };
      throw new Error(`Unknown name "${t.v}"`);
    }
    throw new Error(`Unexpected "${t.v}"`);
  }
  function factor(): Val {
    const b = primary();
    if (peek()?.v === "^") { p++; const e = factor(); return { v: Math.pow(b.v, e.v), len: b.len ? +(b.len * e.v).toFixed(6) : 0 }; }
    return b;
  }
  function term(): Val {
    let v = factor();
    for (;;) {
      const t = peek();
      if (t?.v === "*") { p++; const r = factor(); v = { v: v.v * r.v, len: v.len + r.len }; }
      else if (t?.v === "/") { p++; const r = factor(); v = { v: v.v / r.v, len: v.len - r.len }; }
      // a unit applies to what's before it in the term, so "3/8in" means (3/8) inch; "1in*2" is 2 in
      else if (t && (t.t === "unit" || (t.t === "id" && unitOf(t.v)))) {
        p++; const u = unitOf(t.v)!; v = { v: v.v * UNIT[u], len: 1 };
        // 5' 6": feet and inches
        if (FEET.has(u) && peek()?.t === "num") { const r = term(); if (r.len !== 1) throw new Error("Inches after feet need their mark: 5' 6\""); return { v: v.v + r.v, len: 1 }; }
      }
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
  return r.len > 0 ? r.v : r.v * (ctx.angle ? 1 : ctx.units === "in" ? 25.4 : 1);
}

/**
 * The variables worked out, in whatever order they're listed (one can use another defined below it). One that
 * can't be worked out — a typo, or going round in a circle — is left out, and says why in `errors`.
 */
export function paramCtx(list: { name: string; expr: string }[], units: Units): EvalCtx & { errors: Record<string, string> } {
  const params: Record<string, number> = {}, dims: Record<string, number> = {}, errors: Record<string, string> = {};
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
