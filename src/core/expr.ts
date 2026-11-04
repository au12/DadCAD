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

function tokenize(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      let j = i; while (j < s.length && /[0-9.eE]/.test(s[j]) && !(/[eE]/.test(s[j]) && !/[0-9+-]/.test(s[j + 1] ?? ""))) j++;
      out.push({ t: "num", v: s.slice(i, j) }); i = j; continue;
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

export interface EvalCtx { params?: Record<string, number>; units?: Units; angle?: boolean }

export function evaluate(src: string | number, ctx: EvalCtx = {}): number {
  if (typeof src === "number") return src;
  const toks = tokenize(String(src));
  let p = 0;
  const peek = () => toks[p];
  const defaultScale = ctx.angle ? 1 : ctx.units === "in" ? 25.4 : 1;
  let sawUnit = false;

  function primary(): number {
    const t = toks[p++];
    if (!t) throw new Error("Incomplete expression");
    if (t.t === "num") {
      const n = parseFloat(t.v);
      if (Number.isNaN(n)) throw new Error(`Bad number ${t.v}`);
      return n;
    }
    if (t.t === "op" && t.v === "(") { const v = expr(); expect(")"); return v; }
    if (t.t === "op" && t.v === "-") return -factor();
    if (t.t === "op" && t.v === "+") return factor();
    if (t.t === "id") {
      if (FUNCS[t.v] && peek()?.v === "(") {
        p++; const args: number[] = [];
        if (peek()?.v !== ")") { args.push(expr()); while (peek()?.v === ",") { p++; args.push(expr()); } }
        expect(")"); return FUNCS[t.v](...args);
      }
      if (t.v in CONSTS) return CONSTS[t.v];
      if (ctx.params && t.v in ctx.params) { sawUnit = true; return ctx.params[t.v]; }
      throw new Error(`Unknown name "${t.v}"`);
    }
    throw new Error(`Unexpected "${t.v}"`);
  }
  function postfixUnit(n: number): number {
    const t = peek();
    if (t && (t.t === "unit" || (t.t === "id" && t.v in UNIT))) { p++; sawUnit = true; return n * UNIT[t.v]; }
    return n;
  }
  function factor(): number {
    const b = primary();
    if (peek()?.v === "^") { p++; return Math.pow(b, factor()); }
    return b;
  }
  function term(): number {
    let v = factor();
    for (;;) {
      const t = peek();
      if (t?.v === "*") { p++; v *= factor(); }
      else if (t?.v === "/") { p++; v /= factor(); }
      else break;
    }
    // a unit suffix applies to the whole term, so "3/8in" means (3/8) inch
    return postfixUnit(v);
  }
  function expr(): number {
    let v = term();
    for (;;) {
      const t = peek();
      if (t?.v === "+") { p++; v += term(); }
      else if (t?.v === "-") { p++; v -= term(); }
      else break;
    }
    return v;
  }
  function expect(c: string) { if (toks[p]?.v !== c) throw new Error(`Expected ${c}`); p++; }

  const v = expr();
  if (p < toks.length) throw new Error(`Unexpected "${toks[p].v}"`);
  if (!Number.isFinite(v)) throw new Error("Not a number");
  // values without any explicit unit are interpreted in document units
  return sawUnit ? v : v * defaultScale;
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
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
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
