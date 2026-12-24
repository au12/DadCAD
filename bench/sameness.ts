// The same part, made turned and moved in space and made ten times smaller or eight times bigger: it has to come out the same.
// Nothing outside DadCAD to compare with is needed: where one of them is refused or weighs something else, one of them is wrong.
//   N=40 SEED=1 node bench/run-ts.mjs bench/sameness.ts       KINDS="fillet edge,shell" for some tools only
//   OUT=/tmp/same.json saves the ones that differ; ONLY=turned|small|big
import { writeFileSync } from "node:fs";
import { first, pick, rnd, run, size, start, step } from "./steps";
const N = +(process.env.N ?? 40), SEED = +(process.env.SEED ?? 1); start(SEED);
// (what goes by the axes of space — a draft's pull, a mirror's plane — has nothing to turn)
const KINDS = process.env.KINDS ? process.env.KINDS.split(",") : ["join box", "join box", "cut box", "cut box", "join cylinder", "cut cylinder", "hole", "fillet edge", "fillet edge", "fillet edge", "fillet face", "chamfer edge", "chamfer edge", "shell", "revolve", "loft", "sweep", "push", "push", "pull taper"];
type V = number[]; const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** a turn of `deg` about an axis, and a move */
function turned(feats: any[], ax: V, deg: number, by: V): any[] {
  const l = Math.hypot(...ax), k = ax.map((x) => x / l), c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  const R = (v: V): V => { const d = dot(k, v) * (1 - c), x = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]]; return v.map((q, i) => q * c + x[i] * s + k[i] * d); };
  const P = (v: V): V => R(v).map((q, i) => q + by[i]), ref = (r: any) => ({ ...r, p: P(r.p), ...(r.n ? { n: R(r.n) } : {}) });
  return feats.map((f) => ({ ...f, ...(f.plane?.origin ? { plane: { origin: P(f.plane.origin), normal: R(f.plane.normal), xDir: R(f.plane.xDir) } } : {}), ...(f.edges ? { edges: f.edges.map(ref) } : {}), ...(f.faces ? { faces: f.faces.map(ref) } : {}) }));
}
const LENGTHS = ["radius", "distance", "distance2", "thickness", "diameter", "depth", "cbDiameter", "cbDepth", "csDiameter"];
/** `k` times the size */
function scaled(feats: any[], k: number): any[] {
  const n = (x: any) => String(+(+x * k).toPrecision(12)), P = (v: V) => v.map((x) => x * k), ref = (r: any) => ({ ...r, p: P(r.p) });
  return feats.map((f) => { const g: any = { ...f }; for (const key of LENGTHS) if (typeof g[key] === "string") g[key] = n(g[key]);
    if (g.params) g.params = Object.fromEntries(Object.entries(g.params).map(([a, b]) => [a, n(b)])); if (g.offset) g.offset = g.offset.map(n); if (g.plane?.origin) g.plane = { ...g.plane, origin: P(g.plane.origin) };
    if (g.type === "sketch") { g.points = g.points.map((p: any) => ({ ...p, x: p.x * k, y: p.y * k })); g.entities = g.entities.map((e: any) => (e.r ? { ...e, r: e.r * k } : e)); } else if (g.points) g.points = g.points.map((p: any) => p.map(n));
    if (g.edges) g.edges = g.edges.map(ref); if (g.faces) g.faces = g.faces.map(ref); return g; });
}
let fallen = 0; const err = console.error; console.error = (...a: any[]) => { if (/the kernel stopped/.test(String(a[0]))) fallen++; err(...a); };
const cases: any[] = [], tally: Record<string, number> = {}; let steps = 0;
for (let k = 0; k < N; k++) {
  const feats: any[] = [first()], ax = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.4], deg = size(5, 355, 0.1), by = [size(-150, 150, 0.01), size(-150, 150, 0.01), size(-150, 150, 0.01)]; let ref = await run(feats, "b");
  const ways: [string, (f: any[]) => any[], number][] = ([["turned", (f) => turned(f, ax, deg, by), 1], ["small", (f) => scaled(f, 0.1), 0.1], ["big", (f) => scaled(f, 8), 8]] as [string, (f: any[]) => any[], number][]).filter((w) => !process.env.ONLY || w[0] === process.env.ONLY);
  for (let j = 0, n = 3 + Math.floor(rnd() * 4); j < n; j++) {
    const kind = pick(KINDS), bb = ref.t?.r.bodies.find((x: any) => x.id === "b")?.bbox; if (!bb) break;
    let add: any[] | null; try { add = step(kind, `s${j}`, ref, bb); } catch { continue; } if (!add) continue; steps++;
    const next = [...feats, ...add], id = add[add.length - 1].id; fallen = 0; const a = await run(next, id), okA = !a.err && a.valid; let off = false;
    for (const [name, f, s] of ways) {
      const g = f(next), b = await run(g, id), okB = !b.err && b.valid, v = b.vol / s ** 3; let what = "";
      if (okA !== okB) what = okA ? `refused: ${b.err ?? "invalid"} (as drawn ${a.vol.toFixed(3)})` : `made ${v.toFixed(3)}; as drawn it's refused: ${a.err ?? "invalid"}`;
      else if (okA && Math.abs(v - a.vol) > Math.max(2e-6 * a.vol, 1e-4)) what = `${v.toFixed(4)} for ${a.vol.toFixed(4)} (${(((v - a.vol) / a.vol) * 100).toFixed(4)}%)`;
      else if (okA && b.shape.faces.length !== a.shape.faces.length) what = `${b.shape.faces.length} faces for ${a.shape.faces.length}`;
      if (fallen) { what = "THE KERNEL FELL " + what; fallen = 0; }
      if (what) { const t = `${name} ${/faces for/.test(what) ? "faces" : okA !== okB ? "refused" : "size"}`; tally[t] = (tally[t] ?? 0) + 1; if (!/faces/.test(t)) off = true; cases.push({ k, j, kind, name, what, feats: next, as: g }); console.log(`#${k}.${j} ${kind} ${name}: ${what}`); if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(cases)); }
    }
    if (okA && !off) { feats.push(...add); ref = a; }
  }
}
console.log(`seed ${SEED}: ${steps} steps on ${N} parts; ${Object.entries(tally).map(([k, n]) => `${k} ${n}`).join(", ") || "all the same"}`);
