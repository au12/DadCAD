// A lot of edges at once, held to what they come to one by one: each edge by itself, and what each corner adds when just the edges that meet there are done together.
// However the kernel is asked (all at once, in turns, a piece at a time), the part has to come out the same; a corner that's another shape because of what else was
// picked, or a wall that lost a bit, is off by that much.
//   node bench/run-ts.mjs bench/addup.ts      PART="tray with posts;clevis" only those; TYPE=fillet or chamfer; R=0.4,0.8 the sizes; W="every edge,inside corners,outside edges"; SAY=1 all of them
import { build } from "../tests/lib";
import { everyday } from "../tests/everyday";
import { more } from "./parts";
import { blend } from "../src/kernel/blend";
import { edgeSides, meetAt } from "../src/kernel/meets";
import { within } from "../src/kernel/geom";
/** …or some of them, by their place among all there are (as `bench/sets.ts` numbers them) */
type Pick = "every edge" | "inside corners" | "outside edges" | number[];
const gap = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** what a set of edges takes off or puts in at once (null: refused), and what they should (NaN: one of them, or a corner, won't go by itself) */
export function addUp(s: any, type: "fillet" | "chamfer", R: number, pick: Pick = "every edge"): { n: number; got: number | null; want: number; room: number; ms: number; at: string } | null {
  return within(() => {
    const V = s.volume(), all = edgeSides(s).filter((x) => !x.e.degenerated && x.fs.length === 2 && x.fs[0] !== x.fs[1]).map((x, i) => ({ x, i, g: meetAt(s, x.e, x.fs).angle })).filter((q) => Math.abs(q.g - Math.PI) > 0.02 && (Array.isArray(pick) ? pick.includes(q.i) : pick === "every edge" || q.g > Math.PI === (pick === "inside corners")));
    if (all.length < 2) return null; const ends = (q: (typeof all)[number]) => [q.x.e.startPoint, q.x.e.endPoint], corners: { v: number[]; of: typeof all }[] = [];
    for (const q of all) for (const v of ends(q)) { const c = corners.find((o) => gap(o.v, v) < 1e-4); if (!c) corners.push({ v, of: [q] }); else if (!c.of.includes(q)) c.of.push(q); }
    const known = new Map<string, number>(), does = (l: typeof all) => { const k = l.map((q) => all.indexOf(q)).sort((a, b) => a - b).join(); let d = known.get(k); if (d === undefined) known.set(k, (d = within(() => { const r = blend(s, l.map((q) => q.x.e), type, R); return r && r.size === R ? r.shape.volume() - V : NaN; }, () => []))); return d; };
    const more = (l: typeof all) => does(l) - l.reduce((a, q) => a + does([q]), 0), t0 = performance.now(), got = does(all), ms = performance.now() - t0; let want = 0, at = "";
    for (const q of all) want += does([q]);
    // (two edges between the same two corners, the flat of a post against a wall and the rim round it, meet at both: those two corners go together)
    const lots: { v: number[]; of: typeof all }[] = []; for (const c of corners) { const l = lots.find((o) => o.of.filter((q) => c.of.includes(q)).length > 1); if (l) l.of = [...new Set([...l.of, ...c.of])]; else lots.push({ v: c.v, of: [...c.of] }); }
    for (const { v, of } of lots) if (of.length > 1) { const d = more(of); if (Number.isNaN(d)) at ||= v.map((c) => c.toFixed(2)).join(","); want += d; }
    return { n: all.length, got: Number.isNaN(got) ? null : got, want, room: 0.02 * R ** 3 * Math.sqrt(corners.length) + 2e-3 * R ** 3 * all.length + 3e-7 * V, ms, at };
  }, () => []);
}

if (process.argv.some((a) => a.endsWith("addup.ts"))) {
  const e = process.env, sizes = (e.R ?? "0.4,0.8").split(",").map(Number); await build([]); let n = 0, off = 0, no = 0, nothing = 0;
  for (const [name, parts] of Object.entries({ ...everyday, ...more })) {
    if (e.PART && !e.PART.split(";").includes(name)) continue; const s: any = (await build(parts)).shape("b");
    for (const type of (e.TYPE ?? "fillet,chamfer").split(",") as ("fillet" | "chamfer")[]) for (const R of sizes) for (const w of (e.W ?? "every edge,inside corners,outside edges").split(",") as Pick[]) {
      const r = addUp(s, type, R, w); if (!r) continue; n++; const lost = Number.isNaN(r.want), wrong = r.got !== null && !lost && Math.abs(r.got - r.want) > r.room; if (r.got === null) no++; if (lost) nothing++; if (wrong) off++;
      if (wrong || r.got === null || lost || e.SAY) console.log(`${name} | ${type} ${R} | ${w} (${r.n}) ${r.got === null ? "refused" : r.got.toFixed(4)}, ${lost ? `nothing to hold it to at ${r.at}` : `should be ${r.want.toFixed(4)}`}${wrong ? `: ${((r.got! - r.want) / R ** 3).toFixed(3)} R³ off` : ""} ${r.ms.toFixed(0)} ms`);
    }
  }
  console.log(`${n} sets: ${off} off, ${no} refused, ${nothing} with nothing to hold them to`);
}
