// What's typed in a size box: units, fractions, variables. Every row held to a hand-worked answer (mm, or a plain number); null: refused, with a reason.
import { check } from "./lib";
import { evaluate, paramCtx, fmt, fmtBare, wrapTurn, type EvalCtx } from "../src/core/expr";

const inch: EvalCtx = { units: "in" }, sizes = (units: "mm" | "in", p: Record<string, number>): EvalCtx => ({ units, params: p, dims: Object.fromEntries(Object.keys(p).map((k) => [k, true])) });
const rows: [string, EvalCtx, number | null][] = [
  ["10", {}, 10], ["1", inch, 25.4], ["10mm", inch, 10], ["2*1", inch, 50.8], ["10mm+1in", {}, 35.4], ["1in/2", {}, 12.7], ["5 cm", {}, 50], ["1'", {}, 304.8], ["5 thou", {}, 0.127], ["250 µm", {}, 0.25], ["10 MM", {}, 10],
  ["-2^2", {}, -4], ["2^3^2", {}, 512], ["(1+2)*3", {}, 9], ["--5", {}, 5], [".5", {}, 0.5], ["1e3", {}, 1000], ["sin(30)", {}, 0.5], ["max(1,5)", {}, 5], ["round(2.6)", {}, 3],
  // fractions
  ["1/2 in", {}, 12.7], ["3/8\"", {}, 9.525], ["1/2", inch, 12.7], ["1 1/2 in", {}, 38.1], ["2 1/4", inch, 57.15], ["-1 1/2 in", {}, -38.1], ["2*1 1/2", {}, 3], ["5' 6\"", {}, 1676.4], ["5ft 6 1/2in", {}, 1689.1], ["5' 6", {}, null],
  // as a phone, a word processor or a German keyboard writes them
  ["1.5”", {}, 38.1], ["1½ in", {}, 38.1], ["3 × 4", {}, 12], ["10 − 4", {}, 6], ["1,5", {}, 1.5], ["1,25 mm", {}, 1.25], ["1,500", {}, null], ["1,5,2", {}, null],
  // variables that are lengths
  ["w/2", sizes("in", { w: 30 }), 15], ["w+1", sizes("in", { w: 30 }), 55.4], ["w+1", sizes("mm", { w: 30 }), 31], ["w*h/d", sizes("in", { w: 50, h: 30, d: 20 }), 75], ["w/h*2", sizes("in", { w: 50, h: 25 }), 101.6], ["10/w*h", sizes("in", { w: 50, h: 25 }), 127],
  ["sqrt(w^2+h^2)", sizes("in", { w: 30, h: 40 }), 50], ["sqrt(w^2+1)", sizes("in", { w: 25.4 }), 25.4 * Math.SQRT2], ["max(w,1)", sizes("in", { w: 10 }), 25.4],
  // refused
  ["", {}, null], ["abc", {}, null], ["1/0", {}, null], ["10%", {}, null], ["2(3)", {}, null], ["sqrt(-1)", {}, null], ["3 4", {}, null], ["1.5 1/2", {}, null],
];
const wrong = rows.flatMap(([s, c, want]) => { let v: number | null = null, why = ""; try { v = evaluate(s, c); } catch (e: any) { why = e.message; } return want === null ? (v === null && why ? [] : [`${s} = ${v}`]) : v !== null && Math.abs(v - want) < 1e-9 ? [] : [`${s} = ${v ?? why}, should be ${want}`]; });
check(`${rows.length} typed sizes and formulas`, !wrong.length, wrong.join("; "));
{
  const p = paramCtx([{ name: "area", expr: "w*h" }, { name: "w", expr: "2 in" }, { name: "h", expr: "1 1/2 in" }, { name: "n", expr: "4" }, { name: "a", expr: "b" }, { name: "b", expr: "a" }], "in");
  check("variables worked out in any order; an area over a length is a length", Math.abs(evaluate("area/w", p) - 38.1) < 1e-9 && Math.abs(evaluate("w/n", p) - 12.7) < 1e-9 && Math.abs(evaluate("n", p) - 101.6) < 1e-9, `${evaluate("area/w", p)} ${evaluate("w/n", p)} ${evaluate("n", p)}`);
  check("two that need each other say so", /circle/.test(p.errors.a) && /circle/.test(p.errors.b), JSON.stringify(p.errors));
}
check("sizes are written out plainly", fmt(38.1, "in") === "1.5 in" && fmt(9.525) === "9.53 mm" && fmtBare(9.525) === "9.525" && fmt(-0.0001) === "0 mm" && fmtBare(3.175, "in") === "0.125", [fmt(38.1, "in"), fmt(9.525), fmtBare(9.525), fmt(-0.0001), fmtBare(3.175, "in")].join(" "));
check("a turn past a full circle is the same turn", wrapTurn("370") === "10" && wrapTurn("-370") === "-10" && wrapTurn("360") === "0" && wrapTurn("a*2") === "a*2", [wrapTurn("370"), wrapTurn("-370"), wrapTurn("360")].join(" "));
