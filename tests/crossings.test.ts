// Where splines cross lines, circles and one another (core/crossings.ts, v0.28): every crossing, however close together,
// against a fine walk along the curves; touches and ends that lie on the other curve; and curves on top of one another.
import { check } from "./lib";
import { bezBez, bezCircle, bezLine, bezNearest, zeros } from "../src/core/crossings";
import { bezAt, type Bez } from "../src/core/spline";
import type { V2 } from "../src/core/types";

let seed = 5; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const P = (r = 10): V2 => [2 * r * rnd() - r, 2 * r * rnd() - r], span = (r = 10): Bez => [P(r), P(r), P(r), P(r)];
/** where a signed distance changes sign along 0…1, walked in `n` steps and each change halved down */
const walk = (f: (u: number) => number, n = 4000) => { const out: number[] = []; let was = f(0); for (let i = 1; i <= n; i++) { const u = i / n, v = f(u); if (v > 0 !== was > 0) { let a = (i - 1) / n, b = u; for (let k = 0; k < 50; k++) { const m = (a + b) / 2; if (f(m) > 0 === was > 0) a = m; else b = m; } out.push((a + b) / 2); } was = v; } return out; };

{
  const wrong: string[] = [];
  for (const [roots, touch] of [[[0.25, 0.5, 0.75], false], [[0.1, 0.1000001], false], [[0, 1], false], [[0.3, 0.3], true]] as [number[], boolean][]) {
    let c = [1]; for (const r of roots) { const d = [...c, 0]; for (let i = c.length; i > 0; i--) d[i] = c[i - 1] - r * (c[i] ?? 0); d[0] = -r * c[0]; c = d; }
    const got = zeros(c, touch ? 1e-9 : 0), want = touch ? [0.3] : roots;
    if (got.length !== want.length || got.some((x, i) => Math.abs(x - want[i]) > 1e-7)) wrong.push(`${roots}: ${got}`);
  }
  check("a polynomial's zeros are all found, also two a ten-millionth apart", !wrong.length, wrong.join("; "));
}
{
  let missed = 0, n = 0, extra = 0;
  for (let i = 0; i < 1500; i++) {
    const b = span(), a = P(), d: V2 = [rnd() - 0.5, rnd() - 0.5], L = Math.hypot(...d), c = P(), r = 0.5 + 8 * rnd();
    for (const [got, want] of [[bezLine(b, a, d, 1e-9), walk((u) => { const q = bezAt(b, u); return ((q[0] - a[0]) * d[1] - (q[1] - a[1]) * d[0]) / L; })], [bezCircle(b, c, r, 1e-9), walk((u) => { const q = bezAt(b, u); return Math.hypot(q[0] - c[0], q[1] - c[1]) - r; })]]) {
      n += want.length;
      missed += want.filter((w) => !got.some((g) => Math.abs(g - w) < 1e-6)).length;
      extra += got.filter((g) => !want.some((w) => Math.abs(g - w) < 1e-6)).length;
    }
  }
  // (what the walk itself steps over, two crossings inside a four-thousandth of a span, may be extra: next to never)
  check(`a spline's ${n} crossings with lines and circles are all found`, !missed && extra <= 4, `${missed} missed, ${extra} the walk doesn't have`);
}
{
  let missed = 0, n = 0, extra = 0, off = 0;
  for (let i = 0; i < 400; i++) {
    // (two spans that cross each other's way, one of them walked against the other's nearest side)
    const a = span(), b = span(), got = bezBez(a, b, 1e-7), poly = Array.from({ length: 1201 }, (_, k) => bezAt(b, k / 1200)), want: [number, number][] = [];
    for (let k = 0; k < 1200; k++) {
      const p = bezAt(a, k / 1200), q = bezAt(a, (k + 1) / 1200);
      for (let j = 0; j < 1200; j++) {
        const r = poly[j], s = poly[j + 1]; if (Math.max(p[0], q[0]) < Math.min(r[0], s[0]) || Math.max(r[0], s[0]) < Math.min(p[0], q[0]) || Math.max(p[1], q[1]) < Math.min(r[1], s[1]) || Math.max(r[1], s[1]) < Math.min(p[1], q[1])) continue;
        const x = (u: V2, v: V2, w: V2) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
        if (x(p, q, r) > 0 !== x(p, q, s) > 0 && x(r, s, p) > 0 !== x(r, s, q) > 0) want.push([(k + 0.5) / 1200, (j + 0.5) / 1200]);
      }
    }
    n += want.length;
    missed += want.filter(([u, v]) => !got.some(([s, t]) => Math.abs(s - u) < 0.004 && Math.abs(t - v) < 0.004)).length;
    extra += got.filter(([s, t]) => !want.some(([u, v]) => Math.abs(s - u) < 0.004 && Math.abs(t - v) < 0.004)).length;
    for (const [s, t] of got) { const p = bezAt(a, s), q = bezAt(b, t); off = Math.max(off, Math.hypot(p[0] - q[0], p[1] - q[1])); }
  }
  check(`two splines' ${n} crossings are all found, each on both`, !missed && extra <= 3 && off < 1e-7, `${missed} missed, ${extra} more than the walk has, off by up to ${off}`);
}
{
  const b: Bez = [[0, 0], [2, 4], [6, 4], [8, 0]], top = bezAt(b, 0.5)[1];
  const touch = bezLine(b, [0, top], [1, 0], 1e-6), ends = bezLine(b, [-3, 0], [1, 0], 1e-6), under = bezLine(b, [0, top - 1e-3], [1, 0], 1e-6), clear = bezLine(b, [0, top + 1e-3], [1, 0], 1e-6);
  check("a line that touches a spline's top touches it once; a hair lower it crosses twice, a hair higher not at all", touch.length === 1 && Math.abs(touch[0] - 0.5) < 1e-6 && under.length === 2 && clear.length === 0 && ends.length === 2 && ends[0] === 0 && ends[1] === 1, JSON.stringify({ touch, under, clear, ends }));
  // two arches, one upside down on the other's top
  const up: Bez = b.map(([x, y]) => [x, 2 * top - y]) as Bez, kiss = bezBez(b, up, 1e-6);
  check("two splines that touch at their tops touch once", kiss.length === 1 && Math.abs(kiss[0][0] - 0.5) < 2e-3, JSON.stringify(kiss));
  const same = bezBez(b, b.map((q) => [...q]) as Bez, 1e-6), back = bezBez(b, [...b].reverse() as Bez, 1e-6);
  check("a spline on top of itself meets itself at its ends", same.length === 2 && back.length === 2, JSON.stringify({ same, back }));
  const next: Bez = [[8, 0], [10, -4], [12, -4], [14, 0]], join = bezBez(b, next, 1e-6);
  check("one that runs on from another meets it once, at the end", join.length === 1 && join[0][0] === 1 && join[0][1] === 0, JSON.stringify(join));
  let far = 0; for (let i = 0; i < 300; i++) { const c = span(), p = P(12), got = bezNearest(c, p).d; let d = Infinity; for (let k = 0; k <= 4000; k++) { const q = bezAt(c, k / 4000); d = Math.min(d, Math.hypot(q[0] - p[0], q[1] - p[1])); } far = Math.max(far, got - d); }
  check("the nearest point of a spline is the nearest", far < 1e-9, String(far));
}
