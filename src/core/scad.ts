// OpenSCAD files, run here: a lexer, a parser and an interpreter for the OpenSCAD language (2021 semantics), giving
// back the CSG tree of core/scadcsg.ts that the kernel builds real solids from. Nothing of OpenSCAD itself is used.
//
// What it makes: cube, sphere, cylinder, polyhedron; square, circle, polygon; translate, rotate, scale, mirror,
// multmatrix (pushed down to the leaves); union, difference, intersection; linear_extrude, rotate_extrude.
// What it runs: variables (the last assignment in a block wins, for the whole block), modules with children(),
// functions (recursive, and function literals), if / for / intersection_for / let / echo / assert, list
// comprehensions, ranges, vector maths, the built-in functions, $-variables (dynamically scoped).
// Also offset (round, sharp or chamfered; under a uniform scale), hull and minkowski (2D and 3D), resize (from the
// shape's bounding box, worked out here) and text (in DadCAD's font).
// What it refuses (ScadUnsupported): import, surface, projection, include / use of library files,
// and the other modules OpenSCAD has that DadCAD can't make.

import { IDENTITY, ScadError, ScadUnsupported, type Csg2, type Csg3, type M34, type ScadParam, type ScadResult, type V2, type V3 } from "./scadcsg";

export { ScadError, ScadUnsupported };
export type { ScadParam, ScadResult };

// ================================================================ limits
const MAX_DEPTH = 1000;          // nested module / function calls
const MAX_STEPS = 200_000;       // loop iterations (for, list comprehensions)
const MAX_LEAVES = 5_000;        // shapes made
const MAX_CALLS = 2_000_000;     // function calls in all (runaway recursion that stays shallow)

// ================================================================ lexer
type TokT = "num" | "str" | "id" | "op" | "inc" | "eof";
interface Tok { t: TokT; v: any; line: number; pos: number }

const OPS2 = ["==", "!=", "<=", ">=", "&&", "||"];
const OPS1 = "+-*/%^<>!?:=,;()[]{}.#";

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0, line = 1;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === "\n") { line++; i++; continue; }
    if (c === " " || c === "\t" || c === "\r" || c === "\f" || c === "\v" || c === "﻿") { i++; continue; }
    if (c === "/" && src[i + 1] === "/") { while (i < n && src[i] !== "\n") i++; continue; }
    if (c === "/" && src[i + 1] === "*") {
      const start = line;
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) { if (src[i] === "\n") line++; i++; }
      if (i >= n) throw new ScadError("A /* comment is never closed", start);
      i += 2; continue;
    }
    const pos = i;
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i, i + 64))!;
      out.push({ t: "num", v: parseFloat(m[0]), line, pos });
      i += m[0].length; continue;
    }
    if (c === '"') {
      let s = ""; const start = line; i++;
      while (i < n && src[i] !== '"') {
        let ch = src[i];
        if (ch === "\n") line++;
        if (ch === "\\") {
          i++; const e = src[i];
          if (e === "n") ch = "\n"; else if (e === "t") ch = "\t"; else if (e === "r") ch = "\r";
          else if (e === "x") { ch = String.fromCharCode(parseInt(src.substr(i + 1, 2), 16) || 0); i += 2; }
          else if (e === "u" || e === "U") {
            const len = e === "u" ? 4 : 6;
            const hex = /^[0-9a-fA-F]+/.exec(src.substr(i + 1, len))?.[0] ?? "";
            ch = hex ? String.fromCodePoint(parseInt(hex, 16)) : ""; i += hex.length;
          } else ch = e ?? "";
        }
        s += ch; i++;
      }
      if (i >= n) throw new ScadError("A string is never closed (missing \")", start);
      i++;
      out.push({ t: "str", v: s, line: start, pos }); continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const m = /^\$?[A-Za-z0-9_]*/.exec(src.slice(i, i + 256))!;
      const id = m[0];
      i += id.length;
      if (id === "include" || id === "use") {
        let j = i; while (j < n && (src[j] === " " || src[j] === "\t")) j++;
        if (src[j] === "<") {
          const end = src.indexOf(">", j);
          if (end < 0) throw new ScadError(`${id} <… is never closed (missing >)`, line);
          out.push({ t: "inc", v: { kind: id, path: src.slice(j + 1, end).trim() }, line, pos });
          i = end + 1; continue;
        }
      }
      out.push({ t: "id", v: id, line, pos }); continue;
    }
    const two = src.substr(i, 2);
    if (OPS2.includes(two)) { out.push({ t: "op", v: two, line, pos }); i += 2; continue; }
    if (OPS1.includes(c)) { out.push({ t: "op", v: c, line, pos }); i++; continue; }
    throw new ScadError(`Unexpected character "${c}"`, line);
  }
  out.push({ t: "eof", v: null, line, pos: n });
  return out;
}

// ================================================================ syntax tree
type Expr =
  | { k: "num"; v: number; line: number }
  | { k: "str"; v: string; line: number }
  | { k: "bool"; v: boolean; line: number }
  | { k: "undef"; line: number }
  | { k: "var"; name: string; line: number }
  | { k: "vec"; items: Item[]; line: number }
  | { k: "range"; a: Expr; s?: Expr; b: Expr; line: number }
  | { k: "bin"; op: string; a: Expr; b: Expr; line: number }
  | { k: "un"; op: string; a: Expr; line: number }
  | { k: "tern"; c: Expr; a: Expr; b: Expr; line: number }
  | { k: "call"; f: Expr; args: Arg[]; line: number }
  | { k: "index"; a: Expr; i: Expr; line: number }
  | { k: "member"; a: Expr; name: string; line: number }
  | { k: "let"; asg: Arg[]; body: Expr; line: number }
  | { k: "assert"; args: Arg[]; body: Expr | null; line: number }
  | { k: "echo"; args: Arg[]; body: Expr | null; line: number }
  | { k: "func"; params: Param[]; body: Expr; line: number };
/** a list element: an expression, or a list comprehension piece */
type Item =
  | Expr
  | { k: "lc_for"; asg: Arg[]; body: Item; line: number }
  | { k: "lc_cfor"; init: Arg[]; cond: Expr; next: Arg[]; body: Item; line: number }
  | { k: "lc_if"; c: Expr; a: Item; b?: Item; line: number }
  | { k: "lc_let"; asg: Arg[]; body: Item; line: number }
  | { k: "lc_each"; a: Item; line: number };
interface Arg { name?: string; e: Expr }
interface Param { name: string; def?: Expr }
type Stmt =
  | { k: "assign"; name: string; e: Expr; line: number; semi: number }
  | { k: "module"; name: string; params: Param[]; body: Stmt[]; line: number }
  | { k: "function"; name: string; params: Param[]; body: Expr; line: number }
  | { k: "inst"; name: string; args: Arg[]; children: Stmt[]; line: number; mods: string[] }
  | { k: "if"; c: Expr; then: Stmt[]; els: Stmt[] | null; line: number; mods: string[] }
  | { k: "block"; body: Stmt[]; line: number; mods: string[] }
  | { k: "include"; kind: string; path: string; line: number };

class Parser {
  i = 0;
  constructor(private toks: Tok[]) {}
  peek(o = 0) { return this.toks[Math.min(this.i + o, this.toks.length - 1)]; }
  next() { return this.toks[this.i++]; }
  isOp(v: string, o = 0) { const t = this.peek(o); return t.t === "op" && t.v === v; }
  isId(v?: string, o = 0) { const t = this.peek(o); return t.t === "id" && (v == null || t.v === v); }
  accept(v: string) { if (this.isOp(v)) { this.i++; return true; } return false; }
  expect(v: string, what?: string): Tok {
    if (this.isOp(v)) return this.next();
    const t = this.peek();
    throw new ScadError(`Expected "${v}"${what ? " " + what : ""} but found ${describe(t)}`, t.line);
  }
  ident(what: string): string {
    const t = this.peek();
    if (t.t !== "id") throw new ScadError(`Expected ${what} but found ${describe(t)}`, t.line);
    this.i++; return t.v;
  }

  program(): Stmt[] {
    const out: Stmt[] = [];
    while (this.peek().t !== "eof") { const s = this.statement(); if (s) out.push(s); }
    return out;
  }
  block(): Stmt[] {
    const out: Stmt[] = [];
    const open = this.expect("{");
    while (!this.isOp("}")) {
      if (this.peek().t === "eof") throw new ScadError("A { block is never closed (missing })", open.line);
      const s = this.statement(); if (s) out.push(s);
    }
    this.next();
    return out;
  }
  statement(): Stmt | null {
    const t = this.peek();
    if (t.t === "inc") { this.next(); return { k: "include", kind: t.v.kind, path: t.v.path, line: t.line }; }
    if (t.t === "op") {
      if (t.v === ";") { this.next(); return null; }
      if (t.v === "{") return { k: "block", body: this.block(), line: t.line, mods: [] };
      if ("!#%*".includes(t.v) && t.v.length === 1) {
        this.next();
        const s = this.statement();
        if (!s || (s.k !== "inst" && s.k !== "if" && s.k !== "block")) throw new ScadError(`"${t.v}" has to come before a module call`, t.line);
        s.mods.push(t.v);
        return s;
      }
      throw new ScadError(`Unexpected ${describe(t)}`, t.line);
    }
    if (t.t !== "id") throw new ScadError(`Unexpected ${describe(t)}`, t.line);
    if (t.v === "module") {
      this.next();
      const name = this.ident("a module name");
      this.expect("(", "after the module name");
      const params = this.params();
      const body = this.childBody();
      return { k: "module", name, params, body, line: t.line };
    }
    if (t.v === "function" && this.isId(undefined, 1)) {
      this.next();
      const name = this.ident("a function name");
      this.expect("(", "after the function name");
      const params = this.params();
      this.expect("=", "after the function's parameters");
      const body = this.expr();
      this.expect(";", "after the function");
      return { k: "function", name, params, body, line: t.line };
    }
    if (t.v === "if" && this.isOp("(", 1)) {
      this.next(); this.next();
      const c = this.expr();
      this.expect(")", "after the if condition");
      const then = this.childBody();
      let els: Stmt[] | null = null;
      if (this.isId("else")) { this.next(); els = this.childBody(); }
      return { k: "if", c, then, els, line: t.line, mods: [] };
    }
    if (this.isOp("=", 1)) {
      this.next(); this.next();
      const e = this.expr();
      const semi = this.expect(";", `after "${t.v} = …"`);
      return { k: "assign", name: t.v, e, line: t.line, semi: semi.pos };
    }
    if (this.isOp("(", 1)) {
      this.next(); this.next();
      const args = this.args(")");
      const children = this.childBody();
      return { k: "inst", name: t.v, args, children, line: t.line, mods: [] };
    }
    const nx = this.peek(1);
    throw new ScadError(`Expected "(" or "=" after "${t.v}" but found ${describe(nx)}`, nx.line);
  }
  /** what follows a module call / if / module definition: ; or a { block } or one statement */
  childBody(): Stmt[] {
    if (this.accept(";")) return [];
    if (this.isOp("{")) return this.block();
    const s = this.statement();
    return s ? [s] : [];
  }
  params(): Param[] {
    const out: Param[] = [];
    while (!this.accept(")")) {
      const name = this.ident("a parameter name");
      let def: Expr | undefined;
      if (this.accept("=")) def = this.expr();
      out.push({ name, def });
      if (!this.accept(",")) { this.expect(")", "after the parameters"); break; }
    }
    return out;
  }
  /** arguments up to (and taking) the closing bracket */
  args(close: string): Arg[] {
    const out: Arg[] = [];
    while (!this.accept(close)) {
      if (this.peek().t === "id" && this.isOp("=", 1)) { const name = this.next().v; this.next(); out.push({ name, e: this.expr() }); }
      else out.push({ e: this.expr() });
      if (!this.accept(",")) { this.expect(close, "after the arguments"); break; }
    }
    return out;
  }

  // ---------------------------------------------------------------- expressions
  expr(): Expr {
    const t = this.peek();
    if (t.t === "id" && this.isOp("(", 1)) {
      if (t.v === "let") { this.next(); this.next(); const asg = this.args(")"); return { k: "let", asg, body: this.expr(), line: t.line }; }
      if (t.v === "assert" || t.v === "echo") {
        this.next(); this.next(); const args = this.args(")");
        const body = this.endsExpr() ? null : this.expr();
        return { k: t.v, args, body, line: t.line } as Expr;
      }
      if (t.v === "function") { this.next(); this.next(); const params = this.params(); return { k: "func", params, body: this.expr(), line: t.line }; }
    }
    return this.ternary();
  }
  /** nothing more to this expression (for assert(…) / echo(…) without a body) */
  endsExpr() { const t = this.peek(); return t.t === "eof" || (t.t === "op" && [";", ",", ")", "]", "}", ":"].includes(t.v)); }
  ternary(): Expr {
    const c = this.or();
    if (this.isOp("?")) {
      const t = this.next();
      const a = this.expr();
      this.expect(":", "in a ? : expression");
      const b = this.expr();
      return { k: "tern", c, a, b, line: t.line };
    }
    return c;
  }
  binLevel(ops: string[], sub: () => Expr): Expr {
    let a = sub();
    while (this.peek().t === "op" && ops.includes(this.peek().v)) { const t = this.next(); a = { k: "bin", op: t.v, a, b: sub(), line: t.line }; }
    return a;
  }
  or(): Expr { return this.binLevel(["||"], () => this.and()); }
  and(): Expr { return this.binLevel(["&&"], () => this.eq()); }
  eq(): Expr { return this.binLevel(["==", "!="], () => this.rel()); }
  rel(): Expr { return this.binLevel(["<", ">", "<=", ">="], () => this.add()); }
  add(): Expr { return this.binLevel(["+", "-"], () => this.mul()); }
  mul(): Expr { return this.binLevel(["*", "/", "%"], () => this.unary()); }
  unary(): Expr {
    const t = this.peek();
    if (t.t === "op" && (t.v === "-" || t.v === "+" || t.v === "!")) {
      this.next(); const a = this.unary();
      if (t.v === "+") return a;
      if (t.v === "-" && a.k === "num") return { k: "num", v: -a.v, line: t.line };
      return { k: "un", op: t.v, a, line: t.line };
    }
    return this.pow();
  }
  pow(): Expr {
    const a = this.postfix();
    if (this.isOp("^")) { const t = this.next(); return { k: "bin", op: "^", a, b: this.unary(), line: t.line }; }
    return a;
  }
  postfix(): Expr {
    let a = this.primary();
    for (;;) {
      if (this.isOp("(")) { const t = this.next(); a = { k: "call", f: a, args: this.args(")"), line: t.line }; }
      else if (this.isOp("[")) { const t = this.next(); const i = this.expr(); this.expect("]", "after an index"); a = { k: "index", a, i, line: t.line }; }
      else if (this.isOp(".")) { const t = this.next(); a = { k: "member", a, name: this.ident("a member name (x, y or z)"), line: t.line }; }
      else return a;
    }
  }
  primary(): Expr {
    const t = this.peek();
    if (t.t === "num") { this.next(); return { k: "num", v: t.v, line: t.line }; }
    if (t.t === "str") { this.next(); return { k: "str", v: t.v, line: t.line }; }
    if (t.t === "id") {
      if (t.v === "true" || t.v === "false") { this.next(); return { k: "bool", v: t.v === "true", line: t.line }; }
      if (t.v === "undef") { this.next(); return { k: "undef", line: t.line }; }
      if (["let", "assert", "echo", "function"].includes(t.v) && this.isOp("(", 1)) return this.expr();
      this.next(); return { k: "var", name: t.v, line: t.line };
    }
    if (this.isOp("(")) { this.next(); const e = this.expr(); this.expect(")", "to close the bracket"); return e; }
    if (this.isOp("[")) return this.vector();
    throw new ScadError(`Expected a value but found ${describe(t)}`, t.line);
  }
  vector(): Expr {
    const open = this.expect("[");
    const items: Item[] = [];
    if (this.accept("]")) return { k: "vec", items, line: open.line };
    const first = this.item();
    if (this.isOp(":") && isExpr(first)) {
      this.next();
      const b = this.expr();
      if (this.accept(":")) { const c = this.expr(); this.expect("]", "to close the range"); return { k: "range", a: first, s: b, b: c, line: open.line }; }
      this.expect("]", "to close the range");
      return { k: "range", a: first, b, line: open.line };
    }
    items.push(first);
    while (this.accept(",")) { if (this.isOp("]")) break; items.push(this.item()); }
    this.expect("]", "to close the list");
    return { k: "vec", items, line: open.line };
  }
  item(): Item {
    const t = this.peek();
    if (t.t === "id" && this.isOp("(", 1)) {
      if (t.v === "for") {
        this.next(); this.next();
        const init = this.forArgs();
        if (this.accept(";")) {
          const cond = this.expr(); this.expect(";", "in a for (…; …; …)");
          const next = this.args(")");
          return { k: "lc_cfor", init, cond, next, body: this.item(), line: t.line };
        }
        this.expect(")", "after the for");
        return { k: "lc_for", asg: init, body: this.item(), line: t.line };
      }
      if (t.v === "if") {
        this.next(); this.next();
        const c = this.expr(); this.expect(")", "after the if condition");
        const a = this.item();
        let b: Item | undefined;
        if (this.isId("else")) { this.next(); b = this.item(); }
        return { k: "lc_if", c, a, b, line: t.line };
      }
      if (t.v === "let") { this.next(); this.next(); const asg = this.args(")"); return { k: "lc_let", asg, body: this.item(), line: t.line }; }
    }
    if (t.t === "id" && t.v === "each") { this.next(); return { k: "lc_each", a: this.item(), line: t.line }; }
    if (this.isOp("(") && this.isId(undefined, 1) && ["for", "if", "let", "each"].includes(this.peek(1).v)) {
      // a bracketed comprehension piece
      this.next(); const it = this.item(); this.expect(")", "to close the bracket"); return it;
    }
    return this.expr();
  }
  /** for (a = …, b = …   — stops before ; or ) */
  forArgs(): Arg[] {
    const out: Arg[] = [];
    for (;;) {
      const name = this.ident("a loop variable");
      this.expect("=", `after the loop variable "${name}"`);
      out.push({ name, e: this.expr() });
      if (!this.accept(",")) break;
    }
    return out;
  }
}
const describe = (t: Tok) => t.t === "eof" ? "the end of the file" : t.t === "str" ? `"${t.v}"` : t.t === "inc" ? `${t.v.kind} <${t.v.path}>` : `"${t.v}"`;
const isExpr = (i: Item): i is Expr => !i.k.startsWith("lc_");

export function parseScad(src: string): Stmt[] { return new Parser(lex(src)).program(); }

// ================================================================ values
class Range { constructor(public a: number, public s: number, public b: number) {} }
class FnVal { constructor(public params: Param[], public body: Expr, public env: Env) {} }
type Val = number | boolean | string | undefined | Val[] | Range | FnVal;

interface FnDef { params: Param[]; body: Expr; env: Env }
interface ModDef { params: Param[]; body: Stmt[]; env: Env }
interface CallInfo { children: Stmt[]; callerEnv: Env }

class Env {
  vars = new Map<string, Val>();
  funcs = new Map<string, FnDef>();
  mods = new Map<string, ModDef>();
  call?: CallInfo;
  /** `lex`: where names are looked up; `dyn`: where $-variables come from (the caller) */
  constructor(public lex: Env | null, public dyn: Env | null) {}
}

const DOLLAR_DEFAULTS: Record<string, Val> = { $fn: 0, $fa: 12, $fs: 2, $t: 0, $preview: false, $children: 0 };

const isNum = (v: Val): v is number => typeof v === "number" && !Number.isNaN(v);
const isVec = (v: Val): v is Val[] => Array.isArray(v);
const truthy = (v: Val): boolean => {
  if (v === undefined || v === false || v === 0 || v === "" || (typeof v === "number" && Number.isNaN(v))) return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
};

function fmtNum(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  if (x === 0) return "0";
  const e = x.toExponential(5);
  const exp = parseInt(e.slice(e.indexOf("e") + 1), 10);
  const strip = (s: string) => (s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s);
  if (exp < -4 || exp >= 6) {
    const mant = strip(e.slice(0, e.indexOf("e")));
    return `${mant}e${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
  }
  return strip(x.toFixed(Math.max(0, 5 - exp)));
}
function str(v: Val, quote = false): string {
  if (v === undefined) return "undef";
  if (typeof v === "number") return fmtNum(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "string") return quote ? JSON.stringify(v) : v;
  if (v instanceof Range) return `[${fmtNum(v.a)} : ${fmtNum(v.s)} : ${fmtNum(v.b)}]`;
  if (v instanceof FnVal) return `function(${v.params.map((p) => p.name).join(", ")})`;
  return `[${v.map((x) => str(x, true)).join(", ")}]`;
}
function equal(a: Val, b: Val): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equal(x, b[i]));
  if (a instanceof Range && b instanceof Range) return a.a === b.a && a.s === b.s && a.b === b.b;
  return a === b;
}

// exact sines and cosines at the angles people type (OpenSCAD does the same)
function sind(d: number): number {
  const r = ((d % 360) + 360) % 360;
  if (r === 0 || r === 180) return 0;
  if (r === 90) return 1;
  if (r === 270) return -1;
  if (r === 30 || r === 150) return 0.5;
  if (r === 210 || r === 330) return -0.5;
  return Math.sin((d * Math.PI) / 180);
}
function cosd(d: number): number {
  const r = ((d % 360) + 360) % 360;
  if (r === 90 || r === 270) return 0;
  if (r === 0) return 1;
  if (r === 180) return -1;
  if (r === 60 || r === 300) return 0.5;
  if (r === 120 || r === 240) return -0.5;
  return Math.cos((d * Math.PI) / 180);
}
const DEG = 180 / Math.PI;

// ================================================================ matrices (row-major 3 × 4)
function mmul(A: M34, B: M34): M34 {
  const C = new Array(12).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) C[r * 4 + c] = A[r * 4] * B[c] + A[r * 4 + 1] * B[4 + c] + A[r * 4 + 2] * B[8 + c];
    C[r * 4 + 3] = A[r * 4] * B[3] + A[r * 4 + 1] * B[7] + A[r * 4 + 2] * B[11] + A[r * 4 + 3];
  }
  return C;
}
const mTranslate = (v: number[]): M34 => [1, 0, 0, v[0] ?? 0, 0, 1, 0, v[1] ?? 0, 0, 0, 1, v[2] ?? 0];
const mScale = (v: number[]): M34 => [v[0], 0, 0, 0, 0, v[1], 0, 0, 0, 0, v[2], 0];
const mRotX = (a: number): M34 => { const c = cosd(a), s = sind(a); return [1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0]; };
const mRotY = (a: number): M34 => { const c = cosd(a), s = sind(a); return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0]; };
const mRotZ = (a: number): M34 => { const c = cosd(a), s = sind(a); return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0]; };
function mAxisAngle(a: number, v: number[]): M34 {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!(l > 0)) return mRotZ(a);
  const x = v[0] / l, y = v[1] / l, z = v[2] / l, c = cosd(a), s = sind(a), t = 1 - c;
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y, 0,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x, 0,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c, 0,
  ];
}
function mMirror(v: number[]): M34 {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!(l > 0)) return IDENTITY.slice();
  const x = v[0] / l, y = v[1] / l, z = v[2] / l;
  return [1 - 2 * x * x, -2 * x * y, -2 * x * z, 0, -2 * x * y, 1 - 2 * y * y, -2 * y * z, 0, -2 * x * z, -2 * y * z, 1 - 2 * z * z, 0];
}
const tilted = (m: M34) => Math.abs(m[2]) > 1e-9 || Math.abs(m[6]) > 1e-9 || Math.abs(m[8]) > 1e-9 || Math.abs(m[9]) > 1e-9;
const xy = (m: M34, p: number[]): V2 => [m[0] * p[0] + m[1] * p[1] + m[3], m[4] * p[0] + m[5] * p[1] + m[7]];

/** the ellipse a 2 × 2 map [[a, b], [c, d]] makes of the unit circle: semi-axes and the first one's angle */
function ellipseOf(a: number, b: number, c: number, d: number): { rx: number; ry: number; rot: number } {
  const E = (a + d) / 2, F = (a - d) / 2, G = (c + b) / 2, H = (c - b) / 2;
  const Q = Math.hypot(E, H), R = Math.hypot(F, G);
  const a1 = Math.atan2(G, F), a2 = Math.atan2(H, E);
  let rot = ((a2 + a1) / 2) * DEG;
  if (Math.abs(rot) < 1e-12) rot = 0;
  return { rx: Q + R, ry: Math.abs(Q - R), rot };
}

// ================================================================ the interpreter
type Geom = { d: 2; n: Csg2 } | { d: 3; n: Csg3 };
interface Ctx { m: M34; flat: boolean }

/** OpenSCAD modules DadCAD can't make (shown to you by these names) */
const UNSUPPORTED_MODULES = new Set([
  "import", "surface", "projection", "fill", "roof",
  "import_stl", "import_off", "import_dxf", "dxf_linear_extrude", "dxf_rotate_extrude", "parent_module",
]);
const UNSUPPORTED_FUNCTIONS = new Set(["textmetrics", "fontmetrics", "import", "parent_module", "dxf_dim", "dxf_cross", "object", "has_key"]);
const BUILTIN_MODULES = new Set([
  "cube", "sphere", "cylinder", "polyhedron", "square", "circle", "polygon",
  "translate", "rotate", "scale", "mirror", "multmatrix", "color", "render", "group",
  "union", "difference", "intersection", "linear_extrude", "rotate_extrude", "hull", "offset", "text", "minkowski", "resize",
  "for", "intersection_for", "let", "assign", "echo", "assert", "children", "child",
]);

class Interp {
  log: string[] = [];
  leaves = 0;
  steps = 0;
  calls = 0;
  depth = 0;
  unsupported: { what: string; line: number }[] = [];
  hasIncludes = false;
  root: Geom[] | null = null;
  top!: Env;
  warned = new Set<string>();
  constructor(public overrides: Record<string, Val> = {}) {}

  warn(msg: string) { if (!this.warned.has(msg)) { this.warned.add(msg); this.log.push("WARNING: " + msg); } }
  step(line: number) { if (++this.steps > MAX_STEPS) throw new ScadError(`Too big to build here: over ${MAX_STEPS.toLocaleString("en")} loop steps`, line); }
  leaf(line: number) { if (++this.leaves > MAX_LEAVES) throw new ScadError(`Too big to build here: over ${MAX_LEAVES.toLocaleString("en")} shapes`, line); }
  enter(line: number) {
    if (++this.depth > MAX_DEPTH) throw new ScadError(`Recursion too deep (over ${MAX_DEPTH} levels)`, line);
    if (++this.calls > MAX_CALLS) throw new ScadError("Too big to build here: too many function calls", line);
  }
  unsup(what: string, line: number) { if (!this.unsupported.some((u) => u.what === what && u.line === line)) this.unsupported.push({ what, line }); }

  // ---------------------------------------------------------------- names
  lookupVar(name: string, env: Env, line: number): Val {
    if (name[0] === "$") {
      for (let e: Env | null = env; e; e = e.dyn ?? e.lex) if (e.vars.has(name)) return e.vars.get(name);
      return DOLLAR_DEFAULTS[name];
    }
    for (let e: Env | null = env; e; e = e.lex) if (e.vars.has(name)) return e.vars.get(name);
    if (name === "PI") return Math.PI;
    if (!this.hasIncludes) this.warn(`Ignoring unknown variable "${name}" (line ${line})`);
    return undefined;
  }
  lookupFunc(name: string, env: Env): FnDef | undefined {
    for (let e: Env | null = env; e; e = e.lex) { const f = e.funcs.get(name); if (f) return f; }
    return undefined;
  }
  lookupMod(name: string, env: Env): ModDef | undefined {
    for (let e: Env | null = env; e; e = e.lex) { const m = e.mods.get(name); if (m) return m; }
    return undefined;
  }

  // ---------------------------------------------------------------- expressions
  ev(e: Expr, env: Env): Val {
    switch (e.k) {
      case "num": return e.v;
      case "str": return e.v;
      case "bool": return e.v;
      case "undef": return undefined;
      case "var": return this.lookupVar(e.name, env, e.line);
      case "vec": { const out: Val[] = []; for (const it of e.items) this.item(it, env, out); return out; }
      case "range": {
        const a = this.ev(e.a, env), b = this.ev(e.b, env), s = e.s ? this.ev(e.s, env) : 1;
        if (!isNum(a) || !isNum(b) || !isNum(s)) return undefined;
        if (!e.s && a > b) { this.warn(`[${fmtNum(a)}:${fmtNum(b)}] counts down without a step: taken as [${fmtNum(b)}:${fmtNum(a)}] (line ${e.line})`); return new Range(b, 1, a); }
        return new Range(a, s, b);
      }
      case "bin": {
        if (e.op === "&&") return truthy(this.ev(e.a, env)) && truthy(this.ev(e.b, env));
        if (e.op === "||") return truthy(this.ev(e.a, env)) || truthy(this.ev(e.b, env));
        return binop(e.op, this.ev(e.a, env), this.ev(e.b, env));
      }
      case "un": {
        const a = this.ev(e.a, env);
        if (e.op === "!") return !truthy(a);
        return neg(a);
      }
      case "tern": return truthy(this.ev(e.c, env)) ? this.ev(e.a, env) : this.ev(e.b, env);
      case "index": {
        const a = this.ev(e.a, env), i = this.ev(e.i, env);
        if (!isNum(i)) return undefined;
        const k = Math.floor(i);
        if (Array.isArray(a)) return k >= 0 && k < a.length ? a[k] : undefined;
        if (typeof a === "string") { const cs = [...a]; return k >= 0 && k < cs.length ? cs[k] : undefined; }
        return undefined;
      }
      case "member": {
        const a = this.ev(e.a, env);
        const k = { x: 0, y: 1, z: 2 }[e.name];
        if (k == null || !Array.isArray(a)) return undefined;
        return a[k];
      }
      case "let": { const env2 = new Env(env, env); this.assignSeq(e.asg, env2); return this.ev(e.body, env2); }
      case "assert": { this.doAssert(e.args, env, e.line); return e.body ? this.ev(e.body, env) : undefined; }
      case "echo": { this.doEcho(e.args, env); return e.body ? this.ev(e.body, env) : undefined; }
      case "func": return new FnVal(e.params, e.body, env);
      case "call": return this.callExpr(e, env);
    }
  }
  /** let(a = …, b = a + 1): one after another */
  assignSeq(asg: Arg[], env: Env) { for (const a of asg) if (a.name) env.vars.set(a.name, this.ev(a.e, env)); }
  item(it: Item, env: Env, out: Val[]): void {
    switch (it.k) {
      case "lc_for": this.loop(it.asg, env, it.line, (env2) => this.item(it.body, env2, out)); return;
      case "lc_cfor": {
        let env2 = new Env(env, env);
        this.assignSeq(it.init, env2);
        while (truthy(this.ev(it.cond, env2))) {
          this.step(it.line);
          this.item(it.body, env2, out);
          const env3 = new Env(env, env);
          for (const [k, v] of env2.vars) env3.vars.set(k, v);
          for (const a of it.next) if (a.name) env3.vars.set(a.name, this.ev(a.e, env2));
          env2 = env3;
        }
        return;
      }
      case "lc_if": { if (truthy(this.ev(it.c, env))) this.item(it.a, env, out); else if (it.b) this.item(it.b, env, out); return; }
      case "lc_let": { const env2 = new Env(env, env); this.assignSeq(it.asg, env2); this.item(it.body, env2, out); return; }
      case "lc_each": {
        const inner: Val[] = [];
        this.item(it.a, env, inner);
        for (const v of inner) {
          if (Array.isArray(v)) out.push(...v);
          else if (v instanceof Range) for (const x of this.values(v, it.line)) out.push(x);
          else if (typeof v === "string") out.push(...[...v]);
          else out.push(v);
        }
        return;
      }
      default: out.push(this.ev(it, env));
    }
  }
  /** what a for loop runs over */
  values(v: Val, line: number): Val[] {
    if (v instanceof Range) {
      if (v.s === 0 || !Number.isFinite(v.a) || !Number.isFinite(v.b) || !Number.isFinite(v.s)) return [];
      const n = Math.floor((v.b - v.a) / v.s + 1e-9) + 1;
      if (n <= 0) return [];
      if (n > MAX_STEPS) throw new ScadError(`Too big to build here: a range of ${n.toLocaleString("en")} steps`, line);
      return Array.from({ length: n }, (_, i) => v.a + i * v.s);
    }
    if (Array.isArray(v)) return v;
    if (typeof v === "string") return [...v];
    if (v === undefined) return [];
    return [v];
  }
  /** every combination of the loop variables (for (i = …, j = …)) */
  loop(asg: Arg[], env: Env, line: number, body: (env: Env) => void) {
    const go = (k: number, e: Env) => {
      if (k === asg.length) { body(e); return; }
      const a = asg[k];
      for (const v of this.values(this.ev(a.e, e), line)) {
        this.step(line);
        const e2 = new Env(e, e);
        if (a.name) e2.vars.set(a.name, v);
        go(k + 1, e2);
      }
    };
    go(0, env);
  }
  doAssert(args: Arg[], env: Env, line: number) {
    const c = args[0] ? this.ev(args[0].e, env) : undefined;
    if (!truthy(c)) {
      const msg = args[1] ? this.ev(args[1].e, env) : undefined;
      throw new ScadError(`Assertion failed${msg !== undefined ? ": " + str(msg) : ""}`, line);
    }
  }
  doEcho(args: Arg[], env: Env) {
    this.log.push("ECHO: " + args.map((a) => (a.name ? `${a.name} = ` : "") + str(this.ev(a.e, env), true)).join(", "));
  }
  callExpr(e: Extract<Expr, { k: "call" }>, env: Env): Val {
    const evArgs = () => e.args.map((a) => ({ name: a.name, v: this.ev(a.e, env) }));
    if (e.f.k === "var") {
      const name = e.f.name;
      const def = this.lookupFunc(name, env);
      if (def) return this.callFn(def.params, def.body, def.env, evArgs(), env, e.line);
      let fv: Val = undefined;
      for (let x: Env | null = env; x; x = x.lex) if (x.vars.has(name)) { fv = x.vars.get(name); break; }
      if (fv instanceof FnVal) return this.callFn(fv.params, fv.body, fv.env, evArgs(), env, e.line);
      if (Object.prototype.hasOwnProperty.call(BUILTIN_FN, name)) return BUILTIN_FN[name](evArgs(), this, e.line);
      if (UNSUPPORTED_FUNCTIONS.has(name)) { this.unsup(`${name}()`, e.line); return undefined; }
      if (this.hasIncludes) return undefined;
      throw new ScadError(`Unknown function ${name}()`, e.line);
    }
    const f = this.ev(e.f, env);
    if (f instanceof FnVal) return this.callFn(f.params, f.body, f.env, evArgs(), env, e.line);
    this.warn(`Calling something that isn't a function (line ${e.line})`);
    return undefined;
  }
  /** a new scope for a call: parameters bound (positional, then by name; defaults; $-variables passed in) */
  bind(params: Param[], args: { name?: string; v: Val }[], env: Env, line: number) {
    const set = new Set<string>();
    let pi = 0;
    for (const a of args) {
      if (a.name) {
        if (a.name[0] === "$" || params.some((p) => p.name === a.name)) { env.vars.set(a.name, a.v); set.add(a.name); }
        else this.warn(`Unknown parameter "${a.name}" (line ${line})`);
      } else {
        if (pi < params.length) { env.vars.set(params[pi].name, a.v); set.add(params[pi].name); }
        pi++;
      }
    }
    for (const p of params) if (!set.has(p.name)) env.vars.set(p.name, p.def ? this.ev(p.def, env) : undefined);
  }
  callFn(params: Param[], body: Expr, closure: Env, args: { name?: string; v: Val }[], caller: Env, line: number): Val {
    this.enter(line);
    try {
      const env = new Env(closure, caller);
      this.bind(params, args, env, line);
      return this.ev(body, env);
    } finally { this.depth--; }
  }

  // ---------------------------------------------------------------- statements
  /** a block: definitions first, then its assignments (the last one of each name wins), then what it makes */
  block(stmts: Stmt[], env: Env, ctx: Ctx, pick?: (i: number) => boolean): Geom[][] {
    for (const s of stmts) {
      if (s.k === "module") env.mods.set(s.name, { params: s.params, body: s.body, env });
      else if (s.k === "function") env.funcs.set(s.name, { params: s.params, body: s.body, env });
      else if (s.k === "include") this.hasIncludes = true;
    }
    const order: string[] = [];
    const last = new Map<string, Extract<Stmt, { k: "assign" }>>();
    for (const s of stmts) if (s.k === "assign") {
      const prev = last.get(s.name);
      if (prev) this.warn(`"${s.name}" was assigned on line ${prev.line} but overwritten on line ${s.line}`);
      else order.push(s.name);
      last.set(s.name, s);
    }
    for (const name of order) {
      const s = last.get(name)!;
      if (env === this.top && Object.prototype.hasOwnProperty.call(this.overrides, name)) env.vars.set(name, this.overrides[name]);
      else env.vars.set(name, this.ev(s.e, env));
    }
    const groups: Geom[][] = [];
    let i = 0;
    for (const s of stmts) {
      if (s.k !== "inst" && s.k !== "if" && s.k !== "block") continue;
      const idx = i++;
      if (pick && !pick(idx)) continue;
      // echo / assert with nothing under them make nothing, and aren't children of a difference
      const quiet = s.k === "inst" && (s.name === "echo" || s.name === "assert") && !s.children.length;
      const g = this.stmt(s, env, ctx);
      if (!quiet) groups.push(g);
    }
    return groups;
  }
  stmt(s: Extract<Stmt, { k: "inst" | "if" | "block" }>, env: Env, ctx: Ctx): Geom[] {
    if (s.mods.includes("*") || s.mods.includes("%")) return [];
    if (s.mods.includes("!")) {
      const plain = { ...s, mods: s.mods.filter((m) => m !== "!") };
      const g = this.stmt(plain, env, { m: IDENTITY.slice(), flat: ctx.flat });
      if (!this.root) this.root = g;
      return [];
    }
    if (s.k === "if") {
      const branch = truthy(this.ev(s.c, env)) ? s.then : s.els;
      if (!branch) return [];
      return this.block(branch, new Env(env, env), ctx).flat();
    }
    if (s.k === "block") return this.block(s.body, new Env(env, env), ctx).flat();
    return this.inst(s, env, ctx);
  }

  inst(s: Extract<Stmt, { k: "inst" }>, env: Env, ctx: Ctx): Geom[] {
    const user = this.lookupMod(s.name, env);
    if (user) return this.callModule(user, s, env, ctx);
    if (UNSUPPORTED_MODULES.has(s.name)) {
      this.unsup(`${s.name}()`, s.line);
      // still look inside, for more of the same
      try { this.block(s.children, new Env(env, env), ctx); } catch (e) { if (!(e instanceof ScadError)) throw e; }
      return [];
    }
    if (!BUILTIN_MODULES.has(s.name)) {
      if (this.hasIncludes) return [];
      throw new ScadError(`Unknown module ${s.name}()`, s.line);
    }
    return this.builtin(s, env, ctx);
  }
  callModule(def: ModDef, s: Extract<Stmt, { k: "inst" }>, env: Env, ctx: Ctx): Geom[] {
    const args = s.args.map((a) => ({ name: a.name, v: this.ev(a.e, env) }));
    this.enter(s.line);
    try {
      const callEnv = new Env(def.env, env);
      callEnv.call = { children: s.children, callerEnv: env };
      callEnv.vars.set("$children", s.children.filter((c) => c.k === "inst" || c.k === "if" || c.k === "block").length);
      this.bind(def.params, args, callEnv, s.line);
      return this.block(def.body, callEnv, ctx).flat();
    } finally { this.depth--; }
  }
  /** children(), children(i), children([…]), children([a:b]) */
  children(s: Extract<Stmt, { k: "inst" }>, env: Env, ctx: Ctx): Geom[] {
    let call: CallInfo | undefined;
    for (let e: Env | null = env; e; e = e.lex) if (e.call) { call = e.call; break; }
    if (!call) return [];
    const idx = s.args[0] ? this.ev(s.args[0].e, env) : undefined;
    let pick: ((i: number) => boolean) | undefined;
    if (idx !== undefined) {
      const want = new Set((isNum(idx) ? [idx] : this.values(idx, s.line)).filter(isNum).map((x) => Math.floor(x)));
      pick = (i) => want.has(i);
    }
    const cenv = new Env(call.callerEnv, env);
    return this.block(call.children, cenv, ctx, pick).flat();
  }

  // ---------------------------------------------------------------- built-in modules
  builtin(s: Extract<Stmt, { k: "inst" }>, env: Env, ctx: Ctx): Geom[] {
    const name = s.name, line = s.line;
    const pos: Val[] = [], named = new Map<string, Val>();
    // $-variables passed to a built-in module (cylinder(r = 5, $fn = 6)) apply to it and what's under it
    const env2 = new Env(env, env);
    const flow = name === "for" || name === "intersection_for" || name === "let" || name === "assign" || name === "echo" || name === "assert";
    if (!flow) for (const a of s.args) {
      const v = this.ev(a.e, env);
      if (!a.name) pos.push(v);
      else { named.set(a.name, v); if (a.name[0] === "$") env2.vars.set(a.name, v); }
    }
    const arg = (k: string, i: number): Val => (named.has(k) ? named.get(k) : pos[i]);
    const kids = (c: Ctx = ctx) => this.block(s.children, new Env(env2, env2), c);
    const fn = () => { const v = this.lookupVar("$fn", env2, line); return isNum(v) && v >= 3 && v <= 16 ? Math.round(v) : 0; };
    const n3 = (v: Val, d: number): V3 => isNum(v) ? [v, v, v] : isVec(v) ? [0, 1, 2].map((i) => (isNum(v[i]) ? (v[i] as number) : d)) as V3 : [d, d, d];
    const bool = (v: Val) => truthy(v);

    switch (name) {
      // ------------------------------------------------ flow
      case "for": {
        const out: Geom[] = [];
        this.loop(s.args, env, line, (e) => { out.push(...this.block(s.children, new Env(e, e), ctx).flat()); });
        return out;
      }
      case "intersection_for": {
        const groups: Geom[][] = [];
        this.loop(s.args, env, line, (e) => { groups.push(this.block(s.children, new Env(e, e), ctx).flat()); });
        const g = this.intersection(groups, line);
        return g ? [g] : [];
      }
      case "let": case "assign": {
        const e = new Env(env, env); this.assignSeq(s.args, e);
        return this.block(s.children, new Env(e, e), ctx).flat();
      }
      case "echo": this.doEcho(s.args, env); return this.block(s.children, new Env(env, env), ctx).flat();
      case "assert": this.doAssert(s.args, env, line); return this.block(s.children, new Env(env, env), ctx).flat();
      case "children": case "child": return this.children(s, env, ctx);
      case "color": case "render": case "group": case "union": return kids().flat();
      case "difference": { const g = this.difference(kids(), line); return g ? [g] : []; }
      case "intersection": { const g = this.intersection(kids(), line); return g ? [g] : []; }

      // ------------------------------------------------ transforms
      case "translate": case "rotate": case "scale": case "mirror": case "multmatrix": {
        let T: M34;
        if (name === "translate") { const v = arg("v", 0); T = mTranslate(isVec(v) ? v.map((x) => (isNum(x) ? x : 0)) : [0, 0, 0]); }
        else if (name === "scale") { const v = arg("v", 0); const k = isNum(v) ? [v, v, v] : isVec(v) ? [0, 1, 2].map((i) => (isNum(v[i]) ? (v[i] as number) : 1)) : [1, 1, 1]; T = mScale(k); }
        else if (name === "mirror") { const v = arg("v", 0); T = mMirror(isVec(v) ? [0, 1, 2].map((i) => (isNum(v[i]) ? (v[i] as number) : 0)) : [1, 0, 0]); }
        else if (name === "rotate") {
          const a = arg("a", 0), v = arg("v", 1);
          if (isVec(a)) { const r = [0, 1, 2].map((i) => (isNum(a[i]) ? (a[i] as number) : 0)); T = mmul(mRotZ(r[2]), mmul(mRotY(r[1]), mRotX(r[0]))); }
          else if (isNum(a)) T = isVec(v) ? mAxisAngle(a, [0, 1, 2].map((i) => (isNum(v[i]) ? (v[i] as number) : 0))) : mRotZ(a);
          else T = IDENTITY.slice();
        } else {
          const m = arg("m", 0);
          if (!isVec(m) || m.length < 3) throw new ScadError("multmatrix needs a 4 × 4 (or 3 × 4) matrix", line);
          T = [];
          for (let r = 0; r < 3; r++) { const row = m[r]; for (let c = 0; c < 4; c++) T.push(isVec(row) && isNum(row[c]) ? (row[c] as number) : 0); }
        }
        const m = mmul(ctx.m, T);
        if (ctx.flat && tilted(m)) throw new ScadError(`${name}() can't tilt a 2D shape out of its plane (inside an extrusion, turn it about z only)`, line);
        return kids({ m, flat: ctx.flat }).flat();
      }

      // ------------------------------------------------ 3D shapes
      case "cube": {
        const size = n3(arg("size", 0) ?? 1, 1);
        if (!size.every((x) => x > 0)) { this.warn(`cube() with a size of 0 or less makes nothing (line ${line})`); return []; }
        this.leaf(line);
        return [{ d: 3, n: { k: "cube", size, center: bool(arg("center", 1)), m: ctx.m.slice() } }];
      }
      case "sphere": {
        const d = named.get("d"), r0 = arg("r", 0);
        const r = isNum(d) ? d / 2 : isNum(r0) ? r0 : 1;
        if (!(r > 0)) { this.warn(`sphere() with a radius of 0 or less makes nothing (line ${line})`); return []; }
        this.leaf(line);
        return [{ d: 3, n: { k: "sphere", r, m: ctx.m.slice() } }];
      }
      case "cylinder": {
        const h = arg("h", 0) ?? 1;
        const g = (k: string) => named.get(k);
        const r = g("r"), d = g("d"), r1v = arg("r1", 1), r2v = arg("r2", 2), d1 = g("d1"), d2 = g("d2");
        const base = isNum(d) ? d / 2 : isNum(r) ? r : 1;
        const r1 = isNum(d1) ? d1 / 2 : isNum(r1v) ? r1v : base;
        const r2 = isNum(d2) ? d2 / 2 : isNum(r2v) ? r2v : base;
        if (!isNum(h) || !(h > 0) || r1 < 0 || r2 < 0 || !(r1 > 0 || r2 > 0)) { this.warn(`cylinder() with no height or radius makes nothing (line ${line})`); return []; }
        this.leaf(line);
        const n: Csg3 = { k: "cylinder", h, r1, r2, center: bool(arg("center", 3)), m: ctx.m.slice() };
        const sides = fn();
        if (sides) n.sides = sides;
        return [{ d: 3, n }];
      }
      case "polyhedron": {
        const pts = arg("points", 0), faces = named.get("faces") ?? named.get("triangles") ?? pos[1];
        if (!isVec(pts) || !isVec(faces)) throw new ScadError("polyhedron() needs points and faces", line);
        const points = pts.map((p) => { if (!isVec(p) || !isNum(p[0]) || !isNum(p[1])) throw new ScadError("polyhedron(): every point needs x, y and z", line); return [p[0], p[1], isNum(p[2]) ? p[2] : 0] as V3; });
        const fs = faces.map((f) => { if (!isVec(f)) throw new ScadError("polyhedron(): every face is a list of point numbers", line); return f.map((i) => { if (!isNum(i) || i < 0 || i >= points.length) throw new ScadError(`polyhedron(): a face uses point ${str(i)}, which isn't in the points list`, line); return Math.floor(i); }); });
        this.leaf(line);
        return [{ d: 3, n: { k: "polyhedron", points, faces: fs, m: ctx.m.slice() } }];
      }

      // ------------------------------------------------ 2D shapes
      case "square": {
        const v = arg("size", 0) ?? 1;
        const sz = isNum(v) ? [v, v] : isVec(v) ? [isNum(v[0]) ? v[0] : 1, isNum(v[1]) ? v[1] : 1] : [1, 1];
        if (!(sz[0] > 0 && sz[1] > 0)) { this.warn(`square() with a size of 0 or less makes nothing (line ${line})`); return []; }
        const c = bool(arg("center", 1));
        const x0 = c ? -sz[0] / 2 : 0, y0 = c ? -sz[1] / 2 : 0;
        this.leaf(line);
        return [{ d: 2, n: { k: "poly", paths: [[[x0, y0], [x0 + sz[0], y0], [x0 + sz[0], y0 + sz[1]], [x0, y0 + sz[1]]].map((p) => xy(ctx.m, p))] } }];
      }
      case "circle": {
        const d = named.get("d"), r0 = arg("r", 0);
        const r = isNum(d) ? d / 2 : isNum(r0) ? r0 : 1;
        if (!(r > 0)) { this.warn(`circle() with a radius of 0 or less makes nothing (line ${line})`); return []; }
        this.leaf(line);
        const sides = fn();
        if (sides) return [{ d: 2, n: { k: "poly", paths: [Array.from({ length: sides }, (_, i) => xy(ctx.m, [r * cosd((360 * i) / sides), r * sind((360 * i) / sides)]))] } }];
        const m = ctx.m;
        const el = ellipseOf(m[0], m[1], m[4], m[5]);
        if (!(el.ry * r > 1e-12)) return [];
        return [{ d: 2, n: { k: "ellipse", c: [m[3], m[7]], rx: el.rx * r, ry: el.ry * r, rot: el.rot } }];
      }
      case "polygon": {
        const pts = arg("points", 0), paths = arg("paths", 1);
        if (!isVec(pts)) throw new ScadError("polygon() needs a list of points", line);
        const P = pts.map((p) => { if (!isVec(p) || !isNum(p[0]) || !isNum(p[1])) throw new ScadError("polygon(): every point needs x and y", line); return xy(ctx.m, [p[0], p[1]]); });
        let out: V2[][];
        if (isVec(paths) && paths.length) out = paths.map((path) => { if (!isVec(path)) throw new ScadError("polygon(): every path is a list of point numbers", line); return path.map((i) => { if (!isNum(i) || !P[Math.floor(i)]) throw new ScadError(`polygon(): a path uses point ${str(i)}, which isn't in the points list`, line); return P[Math.floor(i)]; }); });
        else out = [P];
        out = out.filter((p) => p.length >= 3);
        if (!out.length) return [];
        this.leaf(line);
        return [{ d: 2, n: { k: "poly", paths: out } }];
      }

      // ------------------------------------------------ hull, offset, text
      case "hull": {
        const gs = kids().flat();
        if (!gs.length) return [];
        if (gs.some((g) => g.d !== gs[0].d)) throw new ScadError("Can't mix 2D and 3D objects in one hull()", line);
        return [{ d: gs[0].d, n: { k: "hull", children: gs.map((g) => g.n) } } as Geom];
      }
      case "minkowski": {
        // M(A ⊕ B) = (M·A) ⊕ (L·B), L = M without its shift: the first child takes the whole placement, the others
        // only its turn / scale (else the shift would be counted once per child)
        const lin = ctx.m.slice(); lin[3] = lin[7] = lin[11] = 0;
        const kidsEnv = new Env(env2, env2);
        const stmts = s.children.filter((c) => c.k === "inst" || c.k === "if" || c.k === "block") as Extract<Stmt, { k: "inst" | "if" | "block" }>[];
        const first = stmts.findIndex((c) => !(c.k === "inst" && (c.name === "echo" || c.name === "assert") && !c.children.length));
        const groups = [
          ...this.block(s.children, kidsEnv, ctx, (i) => i === first),
          ...this.block(s.children, new Env(env2, env2), { m: lin, flat: ctx.flat }, (i) => i !== first),
        ];
        const ops = groups.map((g) => this.union(g, line)).filter((g): g is Geom => !!g);
        if (!ops.length) return [];
        if (ops.some((g) => g.d !== ops[0].d)) throw new ScadError("Can't mix 2D and 3D objects in one minkowski()", line);
        if (ops.length === 1) return [ops[0]];
        return [{ d: ops[0].d, n: { k: "minkowski", children: ops.map((g) => g.n) } } as Geom];
      }
      case "resize": {
        // OpenSCAD's resize: the factors from the shape's bounding box (in its own frame), then scaled about the origin
        const probe = this.union(kids({ m: IDENTITY.slice(), flat: ctx.flat }).flat(), line);
        if (!probe) return [];
        let box: Box | null;
        try { box = probe.d === 3 ? box3(probe.n as Csg3) : box2(probe.n as Csg2); }
        catch (e) { if (e === TEXT_BOX) { this.unsup("resize() of text", line); return []; } throw e; }
        if (!box) return [];
        const dims = probe.d;
        const nsv = arg("newsize", 0), av = arg("auto", 1);
        const ns = [0, 1, 2].map((i) => (isNum(nsv) ? nsv : isVec(nsv) && isNum(nsv[i]) ? (nsv[i] as number) : 0));
        const auto = [0, 1, 2].map((i) => (isVec(av) ? truthy(av[i]) : truthy(av)));
        const f = [1, 1, 1];
        let autoscale = -1;
        const AX = "xyz";
        for (let i = 0; i < dims; i++) if (ns[i] > 0) {
          const ext = box.hi[i] - box.lo[i];
          if (!(ext > 1e-12)) throw new ScadError(`resize(): the shape has no size along ${AX[i]} to stretch`, line);
          f[i] = ns[i] / ext; autoscale = Math.max(autoscale, f[i]);
        }
        for (let i = 0; i < dims; i++) if (!(ns[i] > 0) && auto[i] && autoscale > 0) f[i] = autoscale;
        return kids({ m: mmul(ctx.m, mScale(f)), flat: ctx.flat }).flat();
      }
      case "offset": {
        const gs = kids().flat();
        if (gs.some((g) => g.d === 3)) throw new ScadError("offset() only works on 2D shapes (square, circle, polygon…)", line);
        const child = this.union(gs, line);
        if (!child) return [];
        // the distance has to come out the same every way: only under a rotation, a mirror and a uniform scale
        const m = ctx.m, a = m[0], b = m[1], c = m[4], d = m[5];
        const c1 = a * a + c * c, c2 = b * b + d * d, tol = 1e-9 * Math.max(1, c1, c2);
        if (Math.abs(c1 - c2) > tol || Math.abs(a * b + c * d) > tol) { this.unsup("offset() under a non-uniform scale", line); return []; }
        const k = Math.sqrt(Math.abs(a * d - b * c));
        const r = arg("r", 0), delta = named.get("delta");
        if (isNum(r)) return [{ d: 2, n: { k: "offset", r: r * k, child: child.n as Csg2 } }];
        return [{ d: 2, n: { k: "offset", delta: (isNum(delta) ? delta : 1) * k, chamfer: bool(named.get("chamfer")), child: child.n as Csg2 } }];
      }
      case "text": {
        const t0 = arg("text", 0);
        const t = t0 === undefined ? "" : typeof t0 === "string" ? t0 : str(t0);
        const dir = arg("direction", 6);
        if (dir !== undefined && dir !== "ltr") { this.unsup(`text(direction=${str(dir)})`, line); return []; }
        if (arg("font", 2) !== undefined || arg("language", 7) !== undefined || arg("script", 8) !== undefined) this.warn("fonts aren't supported: text uses DadCAD's font");
        if (!t) return [];
        const size = arg("size", 1), sp = arg("spacing", 5), ha = arg("halign", 3), va = arg("valign", 4);
        const halign = ha === "center" || ha === "right" ? ha : "left";
        const valign = va === "top" || va === "center" || va === "bottom" ? va : "baseline";
        this.leaf(line);
        const m = ctx.m;
        return [{ d: 2, n: { k: "text", text: t, size: isNum(size) ? size : 10, halign, valign, spacing: isNum(sp) ? sp : 1, m: [m[0], m[1], m[4], m[5], m[3], m[7]] } }];
      }

      // ------------------------------------------------ extrusions
      case "linear_extrude": {
        const h = arg("height", 0) ?? 100;
        const shape = this.flat2D(kids({ m: IDENTITY.slice(), flat: true }).flat(), "linear_extrude", line);
        if (!shape) return [];
        if (!isNum(h) || !(h > 0)) { this.warn(`linear_extrude() with a height of 0 or less makes nothing (line ${line})`); return []; }
        const tw = arg("twist", 3), sc = arg("scale", 5);
        const scale: V2 = isNum(sc) ? [sc, sc] : isVec(sc) ? [isNum(sc[0]) ? sc[0] : 1, isNum(sc[1]) ? sc[1] : 1] : [1, 1];
        if (scale[0] < 0 || scale[1] < 0) throw new ScadError("linear_extrude(): the scale can't be negative", line);
        this.leaf(line);
        return [{ d: 3, n: { k: "linear", h, center: bool(arg("center", 1)), twist: isNum(tw) ? tw : 0, scale, shape, m: ctx.m.slice() } }];
      }
      case "rotate_extrude": {
        let angle = arg("angle", 0);
        if (!isNum(angle) || angle === 0) angle = 360;
        angle = Math.max(-360, Math.min(360, angle));
        let shape = this.flat2D(kids({ m: IDENTITY.slice(), flat: true }).flat(), "rotate_extrude", line);
        if (!shape) return [];
        const [lo, hi] = xRange(shape);
        if (lo < -1e-7 && hi > 1e-7) throw new ScadError("rotate_extrude(): the 2D shape has to be all on one side of the Y axis (x ≥ 0)", line);
        if (hi <= 1e-7) shape = mirrorX(shape);
        this.leaf(line);
        return [{ d: 3, n: { k: "rotate", angle, shape, m: ctx.m.slice() } }];
      }
    }
    throw new ScadError(`Unknown module ${name}()`, line);
  }
  /** what's under an extrusion: 2D only, joined */
  flat2D(gs: Geom[], what: string, line: number): Csg2 | null {
    if (gs.some((g) => g.d === 3)) throw new ScadError(`${what}() can only extrude 2D shapes (square, circle, polygon…), not solids`, line);
    const g = this.union(gs, line);
    return g ? (g.n as Csg2) : null;
  }

  // ---------------------------------------------------------------- booleans
  union(gs: Geom[], line: number): Geom | null {
    if (!gs.length) return null;
    const d = gs[0].d;
    if (gs.some((g) => g.d !== d)) throw new ScadError("Can't mix 2D and 3D objects in one shape", line);
    if (gs.length === 1) return gs[0];
    const children: any[] = [];
    for (const g of gs) { if (g.n.k === "union") children.push(...(g.n as any).children); else children.push(g.n); }
    return { d, n: { k: "union", children } } as Geom;
  }
  difference(groups: Geom[][], line: number): Geom | null {
    if (!groups.length) return null;
    const first = this.union(groups[0], line);
    if (!first) return null;
    const rest = groups.slice(1).map((g) => this.union(g, line)).filter((g): g is Geom => !!g);
    if (!rest.length) return first;
    if (rest.some((g) => g.d !== first.d)) throw new ScadError("Can't mix 2D and 3D objects in one difference()", line);
    return { d: first.d, n: { k: "difference", children: [first.n, ...rest.map((g) => g.n)] } } as Geom;
  }
  intersection(groups: Geom[][], line: number): Geom | null {
    const gs = groups.map((g) => this.union(g, line)).filter((g): g is Geom => !!g);
    if (!gs.length) return null;
    if (gs.length === 1) return gs[0];
    if (gs.some((g) => g.d !== gs[0].d)) throw new ScadError("Can't mix 2D and 3D objects in one intersection()", line);
    return { d: gs[0].d, n: { k: "intersection", children: gs.map((g) => g.n) } } as Geom;
  }

  run(prog: Stmt[]): ScadResult {
    this.top = new Env(null, null);
    this.hasIncludes = prog.some((s) => s.k === "include");
    const groups = this.block(prog, this.top, { m: IDENTITY.slice(), flat: false });
    const gs = this.root ?? groups.flat();
    const g = this.union(gs, 1);
    if (g && g.d === 2) throw new ScadError("2D shapes need linear_extrude or rotate_extrude to become a solid");
    return { csg: g ? (g.n as Csg3) : null, log: this.log };
  }
}

/** the x span of a 2D shape (for rotate_extrude) */
function xRange(s: Csg2): [number, number] {
  if (s.k === "poly") { let lo = Infinity, hi = -Infinity; for (const p of s.paths) for (const q of p) { lo = Math.min(lo, q[0]); hi = Math.max(hi, q[0]); } return [lo, hi]; }
  if (s.k === "ellipse") { const t = (s.rot * Math.PI) / 180, w = Math.hypot(s.rx * Math.cos(t), s.ry * Math.sin(t)); return [s.c[0] - w, s.c[0] + w]; }
  if (s.k === "offset") { const [lo, hi] = xRange(s.child), g = Math.max(0, s.r ?? s.delta ?? 0) * (s.r == null && !s.chamfer ? Math.SQRT2 : 1); return [lo - g, hi + g]; }
  if (s.k === "text") {
    // where the letters can be: a generous box round the start of the line, put in place
    const w = s.size * Math.max(1, s.spacing) * [...s.text].length, h = s.size * 1.5, [a, b, c, d, tx] = s.m;
    void c; void d;
    const xs = [[-w, -h], [w, -h], [-w, h], [w, h]].map(([x, y]) => a * x + b * y + tx);
    return [Math.min(...xs), Math.max(...xs)];
  }
  const rs = (s.k === "difference" ? s.children.slice(0, 1) : s.children).map(xRange);
  return [Math.min(...rs.map((r) => r[0])), Math.max(...rs.map((r) => r[1]))];
}
function mirrorX(s: Csg2): Csg2 {
  if (s.k === "poly") return { k: "poly", paths: s.paths.map((p) => p.map(([x, y]) => [-x, y] as V2)) };
  if (s.k === "ellipse") return { ...s, c: [-s.c[0], s.c[1]], rot: -s.rot };
  if (s.k === "offset") return { ...s, child: mirrorX(s.child) };
  if (s.k === "text") { const [a, b, c, d, tx, ty] = s.m; return { ...s, m: [-a, -b, c, d, -tx, ty] }; }
  if (s.k === "hull") return { k: "hull", children: s.children.map(mirrorX) };
  return { k: s.k, children: s.children.map(mirrorX) };
}

// ================================================================ bounding boxes (for resize)
interface Box { lo: number[]; hi: number[] }
/** thrown when a box would need a font's letter shapes (resize() of text) */
const TEXT_BOX = new Error("text has no box here");
const newBox = (n: number): Box => ({ lo: new Array(n).fill(Infinity), hi: new Array(n).fill(-Infinity) });
const grow = (b: Box, p: number[], ext?: number[]) => { for (let i = 0; i < b.lo.length; i++) { const e = ext ? ext[i] : 0; b.lo[i] = Math.min(b.lo[i], p[i] - e); b.hi[i] = Math.max(b.hi[i], p[i] + e); } };
const emptyBox = (b: Box) => b.lo.some((x, i) => !(x <= b.hi[i]));
const boxUnion = (bs: (Box | null)[], n: number): Box | null => { const out = newBox(n); for (const b of bs) if (b) { grow(out, b.lo); grow(out, b.hi); } return emptyBox(out) ? null : out; };
function boxMeet(bs: (Box | null)[]): Box | null {
  if (bs.some((b) => !b)) return null;
  const out: Box = { lo: bs[0]!.lo.map((_, i) => Math.max(...bs.map((b) => b!.lo[i]))), hi: bs[0]!.hi.map((_, i) => Math.min(...bs.map((b) => b!.hi[i]))) };
  return emptyBox(out) ? null : out;
}
function boxSum(bs: (Box | null)[]): Box | null {
  if (bs.some((b) => !b)) return null;
  return { lo: bs[0]!.lo.map((_, i) => bs.reduce((s, b) => s + b!.lo[i], 0)), hi: bs[0]!.hi.map((_, i) => bs.reduce((s, b) => s + b!.hi[i], 0)) };
}
/** a 2D shape's outline, enough for boxes under any affine map: corner points and ellipses (c + u·cos t + v·sin t) */
interface Outline { pts: V2[]; ells: { c: V2; u: V2; v: V2 }[] }
function outline2(s: Csg2): Outline {
  switch (s.k) {
    case "poly": return { pts: s.paths.flat(), ells: [] };
    case "ellipse": {
      const t = (s.rot * Math.PI) / 180, c = Math.cos(t), sn = Math.sin(t);
      return { pts: [], ells: [{ c: s.c, u: [s.rx * c, s.rx * sn], v: [-s.ry * sn, s.ry * c] }] };
    }
    case "union": case "hull": { const o: Outline = { pts: [], ells: [] }; for (const c of s.children) { const x = outline2(c); o.pts.push(...x.pts); o.ells.push(...x.ells); } return o; }
    case "difference": return s.children.length ? outline2(s.children[0]) : { pts: [], ells: [] };
    case "text": throw TEXT_BOX;
    default: {
      // intersection, minkowski, offset: their box's corners
      const b = box2(s);
      return b ? { pts: [[b.lo[0], b.lo[1]], [b.hi[0], b.lo[1]], [b.hi[0], b.hi[1]], [b.lo[0], b.hi[1]]], ells: [] } : { pts: [], ells: [] };
    }
  }
}
function box2(s: Csg2): Box | null {
  switch (s.k) {
    case "intersection": return boxMeet(s.children.map(box2));
    case "minkowski": return boxSum(s.children.map(box2));
    case "offset": {
      const b = box2(s.child); if (!b) return null;
      const g = s.r ?? s.delta ?? 0;
      const out = { lo: b.lo.map((x) => x - g), hi: b.hi.map((x) => x + g) };
      return emptyBox(out) ? null : out;
    }
    default: {
      const o = outline2(s), b = newBox(2);
      for (const p of o.pts) grow(b, p);
      for (const e of o.ells) grow(b, e.c, [Math.hypot(e.u[0], e.v[0]), Math.hypot(e.u[1], e.v[1])]);
      return emptyBox(b) ? null : b;
    }
  }
}
/** a point through a placement */
const at34 = (m: M34, p: number[]): number[] => [0, 1, 2].map((i) => m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3]);
/** how far a placed circle (radius r, in the leaf's xy plane) reaches along each world axis */
const circleExt = (m: M34, r: number) => [0, 1, 2].map((i) => r * Math.hypot(m[i * 4], m[i * 4 + 1]));
function box3(n: Csg3): Box | null {
  const b = newBox(3);
  switch (n.k) {
    case "cube": {
      const [x, y, z] = n.size, o = n.center ? [-x / 2, -y / 2, -z / 2] : [0, 0, 0];
      for (const i of [0, 1]) for (const j of [0, 1]) for (const k of [0, 1]) grow(b, at34(n.m, [o[0] + i * x, o[1] + j * y, o[2] + k * z]));
      return b;
    }
    case "sphere": grow(b, at34(n.m, [0, 0, 0]), [0, 1, 2].map((i) => n.r * Math.hypot(n.m[i * 4], n.m[i * 4 + 1], n.m[i * 4 + 2]))); return b;
    case "cylinder": {
      const z0 = n.center ? -n.h / 2 : 0;
      for (const [z, r] of [[z0, n.r1], [z0 + n.h, n.r2]]) {
        if (n.sides) for (let k = 0; k < n.sides; k++) grow(b, at34(n.m, [r * cosd((360 * k) / n.sides), r * sind((360 * k) / n.sides), z]));
        else grow(b, at34(n.m, [0, 0, z]), circleExt(n.m, r));
      }
      return b;
    }
    case "polyhedron": for (const p of n.points) grow(b, at34(n.m, p)); return emptyBox(b) ? null : b;
    case "linear": {
      const o = outline2(n.shape);
      const z0 = n.center ? -n.h / 2 : 0;
      const L = Math.abs(n.twist) > 1e-9 ? 24 : 1;
      for (let k = 0; k <= L; k++) {
        const f = k / L, ang = -n.twist * f, c = cosd(ang), sn = sind(ang);
        const sx = 1 + (n.scale[0] - 1) * f, sy = 1 + (n.scale[1] - 1) * f;
        const S = (p: V2): V2 => [c * sx * p[0] - sn * sy * p[1], sn * sx * p[0] + c * sy * p[1]];
        const z = z0 + n.h * f;
        for (const p of o.pts) { const q = S(p); grow(b, at34(n.m, [q[0], q[1], z])); }
        for (const e of o.ells) {
          const cc = S(e.c), u = S(e.u), v = S(e.v);
          const lin = (w: V2) => [0, 1, 2].map((i) => n.m[i * 4] * w[0] + n.m[i * 4 + 1] * w[1]);
          const u3 = lin(u), v3 = lin(v);
          grow(b, at34(n.m, [cc[0], cc[1], z]), [0, 1, 2].map((i) => Math.hypot(u3[i], v3[i])));
        }
      }
      return emptyBox(b) ? null : b;
    }
    case "rotate": {
      const o = outline2(n.shape);
      const pts: V2[] = [...o.pts];
      for (const e of o.ells) for (let k = 0; k < 48; k++) { const t = (k / 48) * 2 * Math.PI; pts.push([e.c[0] + e.u[0] * Math.cos(t) + e.v[0] * Math.sin(t), e.c[1] + e.u[1] * Math.cos(t) + e.v[1] * Math.sin(t)]); }
      const steps = Math.max(2, Math.ceil(Math.abs(n.angle) / 7.5));
      for (let k = 0; k <= steps; k++) {
        const a = (n.angle * k) / steps, c = cosd(a), sn = sind(a);
        for (const p of pts) grow(b, at34(n.m, [p[0] * c, p[0] * sn, p[1]]));
      }
      return emptyBox(b) ? null : b;
    }
    case "union": case "hull": return boxUnion(n.children.map(box3), 3);
    case "difference": return n.children.length ? box3(n.children[0]) : null;
    case "intersection": return boxMeet(n.children.map(box3));
    case "minkowski": return boxSum(n.children.map(box3));
  }
}

// ================================================================ operators
function neg(a: Val): Val {
  if (isNum(a)) return -a;
  if (Array.isArray(a)) return a.map(neg);
  return undefined;
}
function elementwise(a: Val[], b: Val[], f: (x: Val, y: Val) => Val): Val[] {
  const n = Math.min(a.length, b.length);
  return Array.from({ length: n }, (_, i) => f(a[i], b[i]));
}
function binop(op: string, a: Val, b: Val): Val {
  switch (op) {
    case "+": case "-": {
      if (typeof a === "number" && typeof b === "number") return op === "+" ? a + b : a - b;
      if (Array.isArray(a) && Array.isArray(b)) return elementwise(a, b, (x, y) => binop(op, x, y));
      return undefined;
    }
    case "*": {
      if (typeof a === "number" && typeof b === "number") return a * b;
      if (Array.isArray(a) && typeof b === "number") return a.map((x) => binop("*", x, b));
      if (typeof a === "number" && Array.isArray(b)) return b.map((x) => binop("*", a, x));
      if (Array.isArray(a) && Array.isArray(b)) {
        const aM = a.length > 0 && a.every(Array.isArray), bM = b.length > 0 && b.every(Array.isArray);
        if (!aM && !bM) {
          // dot product
          if (a.length !== b.length || !a.every(isNum) || !b.every(isNum)) return undefined;
          let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] as number) * (b[i] as number);
          return s;
        }
        if (aM && !bM) return a.map((row) => binop("*", row, b));                      // matrix · vector
        if (!aM && bM) {                                                                // vector · matrix
          const cols = (b[0] as Val[]).length;
          if (a.length !== b.length) return undefined;
          return Array.from({ length: cols }, (_, j) => binop("*", a, b.map((row) => (row as Val[])[j])));
        }
        const cols = (b[0] as Val[]).length;                                            // matrix · matrix
        return a.map((row) => Array.from({ length: cols }, (_, j) => binop("*", row, b.map((r) => (r as Val[])[j]))));
      }
      return undefined;
    }
    case "/": {
      if (typeof a === "number" && typeof b === "number") return a / b;
      if (Array.isArray(a) && typeof b === "number") return a.map((x) => binop("/", x, b));
      if (typeof a === "number" && Array.isArray(b)) return b.map((x) => binop("/", a, x));
      return undefined;
    }
    case "%": return typeof a === "number" && typeof b === "number" ? a % b : undefined;
    case "^": return typeof a === "number" && typeof b === "number" ? Math.pow(a, b) : undefined;
    case "==": return equal(a, b);
    case "!=": return !equal(a, b);
    case "<": case ">": case "<=": case ">=": {
      const ok = (typeof a === "number" && typeof b === "number") || (typeof a === "string" && typeof b === "string") || (typeof a === "boolean" && typeof b === "boolean");
      if (!ok) return undefined;
      const x = a as any, y = b as any;
      return op === "<" ? x < y : op === ">" ? x > y : op === "<=" ? x <= y : x >= y;
    }
  }
  return undefined;
}

// ================================================================ built-in functions
type BArgs = { name?: string; v: Val }[];
const num1 = (f: (x: number) => number) => (a: BArgs): Val => (isNum(a[0]?.v) ? f(a[0].v as number) : undefined);
function mulberry(seed: number) {
  let t = seed >>> 0;
  return () => { t += 0x6d2b79f5; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296; };
}
const nums = (a: BArgs): number[] | null => {
  const vs = a.length === 1 && Array.isArray(a[0].v) ? (a[0].v as Val[]) : a.map((x) => x.v);
  return vs.every(isNum) ? (vs as number[]) : null;
};
const BUILTIN_FN: Record<string, (a: BArgs, it: Interp, line: number) => Val> = {
  abs: num1(Math.abs),
  sign: num1((x) => (x > 0 ? 1 : x < 0 ? -1 : 0)),
  sin: num1(sind), cos: num1(cosd),
  tan: num1((d) => { const r = ((d % 180) + 180) % 180; if (r === 0) return 0; if (r === 45) return 1; if (r === 135) return -1; return Math.tan((d * Math.PI) / 180); }),
  asin: num1((x) => Math.asin(x) * DEG), acos: num1((x) => Math.acos(x) * DEG), atan: num1((x) => Math.atan(x) * DEG),
  atan2: (a) => (isNum(a[0]?.v) && isNum(a[1]?.v) ? Math.atan2(a[0].v as number, a[1].v as number) * DEG : undefined),
  floor: num1(Math.floor), ceil: num1(Math.ceil),
  round: num1((x) => Math.sign(x) * Math.round(Math.abs(x))),
  ln: num1(Math.log), exp: num1(Math.exp), sqrt: num1(Math.sqrt),
  log: (a) => {
    if (a.length >= 2 && isNum(a[0].v) && isNum(a[1].v)) return Math.log(a[1].v as number) / Math.log(a[0].v as number);
    return isNum(a[0]?.v) ? Math.log10(a[0].v as number) : undefined;
  },
  pow: (a) => (isNum(a[0]?.v) && isNum(a[1]?.v) ? Math.pow(a[0].v as number, a[1].v as number) : undefined),
  min: (a) => { const v = nums(a); return v && v.length ? Math.min(...v) : undefined; },
  max: (a) => { const v = nums(a); return v && v.length ? Math.max(...v) : undefined; },
  norm: (a) => { const v = a[0]?.v; return isVec(v) && v.every(isNum) ? Math.hypot(...(v as number[])) : undefined; },
  cross: (a) => {
    const x = a[0]?.v, y = a[1]?.v;
    if (!isVec(x) || !isVec(y) || !x.every(isNum) || !y.every(isNum)) return undefined;
    const p = x as number[], q = y as number[];
    if (p.length === 2 && q.length === 2) return p[0] * q[1] - p[1] * q[0];
    if (p.length !== 3 || q.length !== 3) return undefined;
    return [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  },
  len: (a) => { const v = a[0]?.v; return Array.isArray(v) ? v.length : typeof v === "string" ? [...v].length : undefined; },
  concat: (a) => { const out: Val[] = []; for (const x of a) { if (Array.isArray(x.v)) out.push(...x.v); else out.push(x.v); } return out; },
  lookup: (a) => {
    const k = a[0]?.v, t = a[1]?.v;
    if (!isNum(k) || !isVec(t)) return undefined;
    const rows = t.filter((r): r is Val[] => isVec(r) && isNum(r[0]) && isNum(r[1])).map((r) => [r[0] as number, r[1] as number]).sort((p, q) => p[0] - q[0]);
    if (!rows.length) return undefined;
    if (k <= rows[0][0]) return rows[0][1];
    if (k >= rows[rows.length - 1][0]) return rows[rows.length - 1][1];
    for (let i = 1; i < rows.length; i++) if (k <= rows[i][0]) { const [x0, y0] = rows[i - 1], [x1, y1] = rows[i]; return y0 + ((k - x0) / (x1 - x0)) * (y1 - y0); }
    return undefined;
  },
  str: (a) => a.map((x) => str(x.v)).join(""),
  chr: (a) => {
    const out: string[] = [];
    const add = (v: Val) => { if (isNum(v)) { if (v >= 1 && v <= 0x10ffff) out.push(String.fromCodePoint(Math.floor(v))); } else if (isVec(v)) v.forEach(add); else if (v instanceof Range) for (let x = v.a; v.s > 0 ? x <= v.b : x >= v.b; x += v.s) add(x); };
    for (const x of a) add(x.v);
    return out.join("");
  },
  ord: (a) => { const v = a[0]?.v; return typeof v === "string" && [...v].length === 1 ? v.codePointAt(0) : undefined; },
  search: (a) => {
    const m = a[0]?.v, t = a[1]?.v, nr = isNum(a[2]?.v) ? Math.floor(a[2].v as number) : 1, col = isNum(a[3]?.v) ? Math.floor(a[3].v as number) : 0;
    if (t === undefined) return undefined;
    const hay: Val[] = typeof t === "string" ? [...t] : isVec(t) ? t : [];
    const key = (x: Val) => (isVec(x) ? x[col] : x);
    const hits = (needle: Val) => { const out: number[] = []; hay.forEach((x, i) => { if (equal(key(x), needle)) out.push(i); }); return out; };
    const one = (needle: Val): Val => { const h = hits(needle); return nr === 1 ? (h.length ? h[0] : []) : nr === 0 ? h : h.slice(0, nr); };
    if (isNum(m) || (typeof m === "string" && typeof t !== "string" && hay.some((x) => equal(key(x), m)))) {
      const h = hits(m); return nr === 0 ? h : h.slice(0, nr);
    }
    if (typeof m === "string") return [...m].map(one).filter((x) => !(nr === 1 && isVec(x) && !x.length));
    if (isVec(m)) return m.map(one);
    return undefined;
  },
  is_undef: (a) => a[0]?.v === undefined,
  is_num: (a) => isNum(a[0]?.v),
  is_bool: (a) => typeof a[0]?.v === "boolean",
  is_string: (a) => typeof a[0]?.v === "string",
  is_list: (a) => Array.isArray(a[0]?.v),
  is_function: (a) => a[0]?.v instanceof FnVal,
  rands: (a) => {
    const lo = a[0]?.v, hi = a[1]?.v, n = a[2]?.v, seed = a[3]?.v;
    if (!isNum(lo) || !isNum(hi) || !isNum(n)) return undefined;
    const r = mulberry(isNum(seed) ? Math.floor(seed * 1000003) : 20210130);
    return Array.from({ length: Math.max(0, Math.min(100000, Math.floor(n))) }, () => lo + r() * (hi - lo));
  },
  version: () => [2021, 1, 0],
  version_num: () => 20210100,
};

// ================================================================ the public API
/** run an OpenSCAD file: the solid it makes, as a CSG tree (top-level assignments named in `overrides` take those values) */
export function runScad(src: string, overrides: Record<string, number | boolean | string | number[]> = {}): ScadResult {
  const prog = parseScad(src);
  const includes = prog.filter((s): s is Extract<Stmt, { k: "include" }> => s.k === "include").map((s) => ({ what: `${s.kind} <${s.path}>`, line: s.line }));
  const it = new Interp(overrides as Record<string, Val>);
  let res: ScadResult | null = null, err: unknown = null;
  try { res = it.run(prog); }
  catch (e) {
    if (e instanceof RangeError) err = new ScadError("Recursion too deep to build here");
    else err = e;
  }
  const seen = new Set<string>();
  const uniqIncludes = includes.filter((i) => (seen.has(i.what) ? false : (seen.add(i.what), true)));
  if (uniqIncludes.length || it.unsupported.length) throw new ScadUnsupported([...uniqIncludes, ...it.unsupported]);
  if (err) throw err;
  return res!;
}

/**
 * The file's Customizer parameters: top-level assignments of a plain value (a number, true / false, a string, a
 * list of numbers), before the first module or function definition and outside the Hidden group — as Thingiverse
 * and OpenSCAD's Customizer show them. Groups come from /* [Name] *\/ comments, descriptions from the comment just
 * above, and sliders / drop-downs from a // [...] comment at the end of the line.
 */
export function scadParams(src: string): ScadParam[] {
  const prog = parseScad(src);
  const lines = src.split(/\r?\n/);
  // group markers: /* [Name] */ on their own, by line
  const groups: { line: number; name: string }[] = [];
  const re = /\/\*\s*\[([^\]]*)\]\s*\*\//g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) groups.push({ line: src.slice(0, m.index).split("\n").length, name: m[1].trim() });
  const out: ScadParam[] = [];
  for (const s of prog) {
    if (s.k === "module" || s.k === "function") break;
    if (s.k !== "assign" || s.name[0] === "$") continue;
    const value = literal(s.e);
    if (value === undefined) continue;
    const grp = [...groups].reverse().find((g) => g.line <= s.line);
    if (grp && grp.name.toLowerCase() === "hidden") continue;
    if (out.some((p) => p.name === s.name)) { const prev = out.findIndex((p) => p.name === s.name); out.splice(prev, 1); }
    const p: ScadParam = { name: s.name, value, line: s.line };
    if (grp) p.group = grp.name;
    // the description: the comment line(s) right above
    const desc: string[] = [];
    for (let l = s.line - 2; l >= 0; l--) {
      const t = lines[l].trim();
      if (!t.startsWith("//")) break;
      desc.unshift(t.replace(/^\/\/+\s?/, "").trim());
    }
    if (desc.length && desc.join(" ").trim()) p.description = desc.join(" ").trim();
    // the annotation: a // comment after the semicolon, on the same line
    const eol = src.indexOf("\n", s.semi);
    const rest = src.slice(s.semi + 1, eol < 0 ? undefined : eol);
    const ci = rest.indexOf("//");
    if (ci >= 0) annotate(p, rest.slice(ci + 2).trim());
    out.push(p);
  }
  return out;
}
/** a plain value written in the file (what the Customizer can show), else undefined */
function literal(e: Expr): number | boolean | string | number[] | undefined {
  if (e.k === "num") return e.v;
  if (e.k === "bool") return e.v;
  if (e.k === "str") return e.v;
  if (e.k === "un" && e.op === "-" && e.a.k === "num") return -e.a.v;
  if (e.k === "vec" && e.items.length) {
    const vs = e.items.map((i) => (isExpr(i) ? literal(i) : undefined));
    if (vs.every((v) => typeof v === "number")) return vs as number[];
  }
  return undefined;
}
function annotate(p: ScadParam, t: string) {
  const isN = (s: string) => /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s.trim());
  const unq = (s: string) => s.trim().replace(/^"(.*)"$/, "$1");
  const br = /^\[(.*)\]/.exec(t);
  if (br) {
    const inner = br[1];
    if (!inner.includes(",")) {
      const parts = inner.split(":").map((x) => x.trim());
      if (parts.every(isN) && parts.length >= 1 && parts.length <= 3) {
        const v = parts.map(Number);
        if (v.length === 1) { p.min = 0; p.max = v[0]; }
        else if (v.length === 2) { p.min = v[0]; p.max = v[1]; }
        else { p.min = v[0]; p.step = v[1]; p.max = v[2]; }
        return;
      }
    }
    const opts = inner.split(",").map((x) => x.trim()).filter((x) => x.length);
    if (!opts.length) return;
    p.options = opts.map((o) => {
      const ci = o.indexOf(":");
      const v = ci >= 0 ? o.slice(0, ci) : o, label = ci >= 0 ? unq(o.slice(ci + 1)) : unq(o);
      const value = typeof p.value === "number" && isN(v) ? Number(v) : unq(v);
      return { value, label };
    });
    return;
  }
  const first = t.split(/\s+/)[0];
  if (first && isN(first) && typeof p.value === "number") p.step = Number(first);
}
