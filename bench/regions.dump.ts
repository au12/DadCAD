// dev aid: the regions mesh import finds in a file (type, size, area, centre, neighbours) as JSON on stdout, and on
// stderr: the stage times (SEGT=1 adds segmentation's own); REG=<id> [NT=n] a region's first facets and how far each
// neighbour's surface is from them; REC=<regex> recognition's log lines that match (fillet?, corner?, bad…) and what it
// found; DEFEAT=<path> the mesh with the features taken out (where it's left open, and the open mesh as <path>.json)
import { readFileSync } from "node:fs";
import { prepare } from "../src/mesh2solid/convert";
import { regionAdjacency, triLabels } from "../src/mesh2solid/segment";
import { read3MF } from "../src/io/export";
const f = process.env.M2S_FILE!;
if (process.env.SEGT) (globalThis as any).SEGT = 1;
(globalThis as any).M2S_PROF = {};
let bytes = new Uint8Array(readFileSync(f));
if (/\.3mf$/i.test(f)) bytes = read3MF(bytes)[0].stl;
const t0 = performance.now();
const p = prepare(bytes, "x.stl");
const ms = performance.now() - t0;
const adj = regionAdjacency(p.topo, triLabels(p.topo, p.regions));
const out = p.regions.map((r) => {
  const V = p.topo.pts(p.topo.verts(r.tris));
  const c = [0, 0, 0]; for (let i = 0; i < V.length; i += 3) for (let k = 0; k < 3; k++) c[k] += V[i + k] / (V.length / 3);
  return { id: r.id, kind: r.kind, n: r.tris.length, area: +p.topo.area(r.tris).toFixed(2), c: c.map((x) => +x.toFixed(2)), model: r.model, nb: [...(adj.get(r.id)?.keys() ?? [])] };
});
console.error(JSON.stringify((globalThis as any).M2S_PROF));
console.log(JSON.stringify({ ms, tol: p.tol, regions: out }));
if (process.env.REG) {
  const fitm = await import("../src/mesh2solid/fit");
  const rid = +process.env.REG;
  const r = p.regions.find((x) => x.id === rid)!;
  const L = triLabels(p.topo, p.regions);
  for (const t of r.tris.slice(0, +(process.env.NT ?? 12))) {
    const vs = [0, 1, 2].map((k) => p.topo.vertex(p.topo.F[3 * t + k]));
    const nbr: number[] = []; for (let k = p.topo.nbrStart[t]; k < p.topo.nbrStart[t + 1]; k++) nbr.push(L[p.topo.nbrList[k]]);
    const cands = new Set<number>([...nbr, ...(adj.get(rid)?.keys() ?? [])]);
    const ds = [...cands].filter((n) => n !== rid).map((n) => { const m = p.regions.find((x) => x.id === n)?.model; return m ? `${n}:${m.type}:${Math.max(...vs.map((v) => Math.abs(fitm.distanceP(m, v)))).toFixed(4)}` : `${n}:free`; });
    console.error(t, vs.map((v) => v.map((x) => x.toFixed(3)).join(",")).join(" | "), "N", [0, 1, 2].map((k) => p.topo.TN[3 * t + k].toFixed(3)).join(","), "nbr", nbr.join(","), "dist", ds.join(" "));
  }
}
if (process.env.REC) {
  const { recognise } = await import("../src/mesh2solid/features");
  (globalThis as any).DBG = 1;
  const log = console.log; const lines: string[] = [];
  console.log = (...a: any[]) => lines.push(a.join(" "));
  const rec = recognise(p.topo, p.regions, p.tol, { blends: new Set(), holes: new Set(), threads: new Set(), pockets: new Set() });
  console.log = log; (globalThis as any).DBG = 0;
  const pat = new RegExp(process.env.REC);
  for (const l of lines) if (pat.test(l)) console.error(l.slice(0, 400));
  console.error("blends", rec.blends.map((b) => `${b.rid}:${b.kind}:${b.size.toFixed(2)}`).join(" "), "corners", rec.corners.join(","), "holes", rec.holes.length, "pockets", rec.pockets.length);
}
if (process.env.DEFEAT) {
  const { recognise, defeature } = await import("../src/mesh2solid/features");
  const { writeFileSync } = await import("node:fs");
  (globalThis as any).M2S_FAILMESH = (m: any, L: Int32Array) => { writeFileSync(process.env.DEFEAT + ".json", JSON.stringify({ V: Array.from(m.V), F: Array.from(m.F), L: Array.from(L) })); };
  const rec = recognise(p.topo, p.regions, p.tol, { blends: new Set(), holes: new Set(), threads: new Set(), pockets: new Set() });
  (globalThis as any).DBG = 1;
  const log = console.log; const lines: string[] = [];
  console.log = (...a: any[]) => lines.push(a.join(" "));
  const d = defeature(p.topo, p.regions, p.tol, rec.blends, rec.corners, rec.holes, rec.pockets);
  console.log = log; (globalThis as any).DBG = 0;
  for (const l of lines) if (/defeature/.test(l)) console.error(l.slice(0, 3000));
  console.error("defeature", d ? "ok" : "failed", rec.blends.length, rec.corners.length);
}
