// The whole mesh → editable part conversion, with intelligent defaults instead of settings:
//   recognise faces → find fillets, chamfers, holes, threads → take them out of the mesh → rebuild the solid →
//   put them back as DadCAD steps and check, with DadCAD's own engine, that the result matches the mesh.
// Anything that doesn't go back on cleanly stays part of the solid, so the result always matches.
import { Engine } from "../kernel/engine";
import { newDoc, type Feature, type ImportFeature } from "../core/types";
import type { Units } from "../core/expr";
import { build } from "./brep";
import { type Prepared, describeRegions, prepare } from "./convert";
import { defeature, recognise, type Recognised } from "./features";
import { Topo } from "./mesh";
import { triLabels } from "./segment";
import { toSteps } from "./timeline";
import { threadVolumeDelta } from "./threads";
import { mark } from "./prof";
import { TripleMap } from "./la";

type OC = any;
export const BODY = "__mesh_import__";

export interface ConvertReport {
  triangles: number; faces: number; recognised: number;
  kinds: Record<string, number>;
  /** what came back as steps */
  steps: { fillets: number; chamfers: number; holes: number; threads: number; pockets: number };
  /** blends / holes found but left in the solid because they wouldn't go back on cleanly */
  kept: number;
  gapsFilled: number;
  warnings: string[];
}
export type ConvertResult =
  | { kind: "solid"; brep: Uint8Array; steps: Feature[]; report: ConvertReport }
  | { kind: "mesh"; reason: string; report: ConvertReport };

export type Progress = (stage: string, f: number) => void;

export async function meshToSolid(oc: OC, bytes: Uint8Array, name: string, opts: { units: Units; features?: boolean }, progress?: Progress): Promise<ConvertResult> {
  const T0 = Date.now();
  const L = (globalThis as any).DBG ? (m: string) => console.log(`[m2s] ${m} at ${Date.now() - T0}ms`) : () => {};
  const p = prepare(bytes, name, progress);
  L(`prepared: ${p.topo.nf} tris, ${p.regions.length} regions`);
  const warnings: string[] = [];
  if (p.gapsFilled) warnings.push(`Closed ${p.gapsFilled} small gap${p.gapsFilled > 1 ? "s" : ""} in the mesh`);
  const report = (faces: number, steps: Feature[], kept: number): ConvertReport => ({
    triangles: p.topo.nf, faces, recognised: p.recognised, kinds: describeRegions(p.regions),
    steps: {
      fillets: steps.filter((s) => s.type === "fillet").reduce((n, s: any) => n + s.edges.length, 0),
      chamfers: steps.filter((s) => s.type === "chamfer").reduce((n, s: any) => n + s.edges.length, 0),
      holes: steps.filter((s) => s.type === "hole").reduce((n, s: any) => n + s.points.length, 0),
      threads: steps.filter((s) => s.type === "thread").length,
      pockets: steps.filter((s) => s.type === "extrude").length,
    },
    kept, gapsFilled: p.gapsFilled, warnings,
  });
  // a sculpture or a scan: almost nothing in it is a plane or a cylinder. Its freeform areas come back as a few
  // smooth patches when they can (a solid you can cut, drill and add to); a solid of thousands of facets helps nobody,
  // so if the patches don't take, it stays a mesh
  let loose = 0; for (const r of p.regions) if (!r.model) loose += r.tris.length;
  if (p.recognised < 0.4 || loose > 20000) {
    const reason = p.recognised < 0.4 ? "organic" : "detailed";
    if (p.topo.nf > 30000) return { kind: "mesh", reason, report: report(0, [], 0) };
    progress?.("Fitting smooth surfaces", 0.6);
    const b = buildBase(oc, p, { blends: [], corners: [], holes: [], threads: [], pockets: [] }, 4000, 6000);
    if (!b || b.faces > 800) return { kind: "mesh", reason, report: report(0, [], 0) };
    warnings.push("The freeform areas came back as smooth surfaces, close to the mesh but not exact");
    return { kind: "solid", brep: b.brep, steps: [], report: report(b.faces, [], 0) };
  }

  const none: Recognised = { blends: [], corners: [], holes: [], threads: [], pockets: [] };
  const exclude = { blends: new Set<number>(), holes: new Set<number>(), threads: new Set<number>(), pockets: new Set<number>() };
  const find = () => (opts.features === false ? none : recognise(p.topo, p.regions, p.tol, exclude));
  mark("misc");
  let rec = find();
  mark("recognise");
  const found = rec.blends.length + rec.holes.length + rec.pockets.length;
  progress?.("Building the solid", 0.72);
  L(`recognised: ${rec.blends.length} blends, ${rec.holes.length} holes, ${rec.threads.length} threads`);
  for (let round = 0; round < 5; round++) {
    const base = buildBase(oc, p, rec);
    L(`built base: ${base ? base.faces + " faces" : "failed"}`);
    if (!base) {
      if (!rec.blends.length && !rec.holes.length && !rec.pockets.length) break;
      rec = { ...none, threads: rec.threads };
      continue;
    }
    // putting fillets back onto a solid of thousands of flat facets takes more memory than a browser tab has: such a
    // part comes back whole (its fillets part of the solid) instead
    if (base.faces > 4000 && (rec.blends.length || rec.holes.length || rec.pockets.length)) {
      warnings.push("Its fillets and holes stay part of the solid: the mesh is cut so finely that putting them back as steps would take too much memory");
      rec = { ...none, threads: [] };
      continue;
    }
    const steps = toSteps(BODY, rec, opts.units, p.tol);
    progress?.("Checking the steps", Math.min(0.97, 0.85 + round * 0.03));
    // threads come back as their crest cylinder in the quick check: the solid then holds that much more
    let expected = p.meshVolume;
    for (const th of rec.threads) { const r = p.regions.find((x) => x.id === th.rid); if (r && r.model?.type === "thread") expected += threadVolumeDelta(p.topo, r.tris, r.model); }
    mark("steps");
    const check = await validate(base.brep, steps.map((s) => s.feature), opts.units, name, expected);
    mark("validate");
    L(`validated: ${check.failed.size} failed, volume ${check.volumeOk ? "ok" : "off"}`);
    if (check.failed.size) {
      // the ones that wouldn't go back on stay in the solid instead; try again without them
      for (const s of steps) if (check.failed.has(s.feature.id)) {
        s.blends.forEach((b) => exclude.blends.add(b));
        s.holes.forEach((i) => exclude.holes.add(rec.holes[i].remove[0]));
        s.threads.forEach((t) => exclude.threads.add(t));
        (s.pockets ?? []).forEach((f) => exclude.pockets.add(f));
      }
      rec = find();
      mark("recognise");
      continue;
    }
    if (!check.volumeOk && (rec.blends.length || rec.holes.length || rec.pockets.length)) {
      warnings.push("Couldn't make the fillets, chamfers and holes editable without changing the shape, so they're part of the solid");
      rec = { ...none, threads: rec.threads };
      continue;
    }
    const feats = steps.map((s) => s.feature);
    const kept = found - rec.blends.length - rec.holes.length - rec.pockets.length;
    return { kind: "solid", brep: base.brep, steps: feats, report: report(base.faces, feats, kept) };
  }
  // last resort: the plain rebuilt solid
  const plain = buildBase(oc, p, { blends: [], corners: [], holes: [], threads: [], pockets: [] });
  if (!plain) return { kind: "mesh", reason: "failed", report: report(0, [], found) };
  return { kind: "solid", brep: plain.brep, steps: [], report: report(plain.faces, [], found) };
}

function buildBase(oc: OC, p: Prepared, rec: Recognised, maxFacets?: number, patchMs?: number): { brep: Uint8Array; faces: number } | null {
  let V = p.topo.V, F = p.topo.F, L = triLabels(p.topo, p.regions);
  if (rec.blends.length || rec.holes.length || rec.pockets.length) {
    mark("misc");
    const d = defeature(p.topo, p.regions, p.tol, rec.blends, rec.corners, rec.holes, rec.pockets);
    mark("defeature");
    if (!d) return null;
    V = d.mesh.V; F = d.mesh.F; L = d.labels;
  }
  mark("misc");
  const topo = new Topo({ V, F });
  const shellOf = new Int32Array(topo.nf), solidOf = new Int32Array(topo.nf);
  for (let t = 0; t < topo.nf; t++) shellOf[t] = topo.body[t];
  // pieces keep the solid they belonged to (a cavity stays inside its solid)
  const solidOfShell = new Map<number, number>();
  // map each new piece to an old piece through a vertex position (pieces never merge or split in defeaturing)
  const oldIndex = new TripleMap(p.topo.V.length / 3);
  for (let v = 0; v < p.topo.V.length / 3; v++) oldIndex.getOrSet(p.topo.V[3 * v] + 0, p.topo.V[3 * v + 1] + 0, p.topo.V[3 * v + 2] + 0, v);
  const oldBodyOfVert = new Int32Array(p.topo.V.length / 3).fill(-1);
  for (let t = 0; t < p.topo.nf; t++) for (let k = 0; k < 3; k++) oldBodyOfVert[p.topo.F[3 * t + k]] = p.topo.body[t];
  for (let t = 0; t < topo.nf; t++) {
    const b = topo.body[t];
    if (solidOfShell.has(b)) continue;
    for (let k = 0; k < 3; k++) {
      const v = F[3 * t + k];
      const o = oldIndex.get(V[3 * v] + 0, V[3 * v + 1] + 0, V[3 * v + 2] + 0);
      if (o >= 0 && oldBodyOfVert[o] >= 0) { solidOfShell.set(b, p.solidOfPiece[oldBodyOfVert[o]]); break; }
    }
  }
  for (let t = 0; t < topo.nf; t++) solidOf[t] = solidOfShell.get(topo.body[t]) ?? topo.body[t];
  const models = new Map(p.regions.map((r) => [r.id, r.model]));
  // regions whose face can't be made come back as facets: never let that turn into a solid of tens of thousands of faces
  let looseTris = 0;
  for (let t = 0; t < L.length; t++) if (!models.get(L[t])) looseTris++;
  mark("base-prep");
  const res = build(oc, { V, F, L, models, shellOf, solidOf, tol: p.tol, scale: p.topo.scale, patchMs, maxFacets: maxFacets ?? Math.max(20000, looseTris, Math.round(0.2 * F.length / 3)) });
  mark("brep");
  if (!res.shape || !res.solids) return null;
  let faces = 0;
  const ex = new oc.TopExp_Explorer(res.shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  for (; ex.More(); ex.Next()) faces++;
  // a single solid is stored as itself, not wrapped in a compound
  let shape = res.shape;
  if (res.solids === 1 && !res.open) {
    const es = new oc.TopExp_Explorer(res.shape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    if (es.More()) shape = es.Current();
  }
  const file = `/m2s_${Date.now()}_${Math.random().toString(36).slice(2)}.brep`;
  oc.BinTools.Write(shape, file, new oc.Message_ProgressRange());
  const brep = oc.FS.readFile(file) as Uint8Array;
  try { oc.FS.unlink(file); } catch { /* */ }
  mark("brep-write");
  return { brep: new Uint8Array(brep), faces };
}

export function b64(u8: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

/** put the steps on the rebuilt solid with DadCAD's own engine: which fail, and does the result match the mesh? */
async function validate(brep: Uint8Array, steps: Feature[], units: Units, name: string, meshVolume: number): Promise<{ failed: Set<string>; volumeOk: boolean }> {
  const eng = new Engine("preview");
  const doc = newDoc("check", units);
  const imp: ImportFeature = { id: BODY, name: "Import", type: "import", format: "brep", fileName: name, data: b64(brep) };
  // threads are drawn on plain cylinders in the quick engine: check the shape without them, then that they go on
  const solidSteps = steps.filter((s) => s.type !== "thread");
  doc.features = [imp, ...solidSteps];
  const failed = new Set<string>();
  const r = await eng.evaluate(doc);
  for (const s of r.status) if ((s.error || s.warning) && s.id !== BODY) failed.add(s.id);
  if (r.status.find((s) => s.id === BODY)?.error) return { failed: new Set(steps.map((s) => s.id)), volumeOk: false };
  let volumeOk = true;
  if (!failed.size) {
    const v = eng.properties([BODY], 1).volume;
    volumeOk = Math.abs(v - meshVolume) <= Math.max(0.004 * meshVolume, 0.5);
    if ((globalThis as any).DBG) {
      console.log("validate: volume", v, "mesh", meshVolume, volumeOk);
      if (!volumeOk) for (let k = 0; k <= solidSteps.length; k++) {
        doc.features = [imp, ...solidSteps.slice(0, k)];
        await eng.evaluate(doc);
        console.log("   after", k, k ? solidSteps[k - 1].name : "base", eng.properties([BODY], 1).volume.toFixed(2), JSON.stringify(solidSteps[k - 1] ?? {}).slice(0, 400));
      }
    }
  }
  const threads = steps.filter((s) => s.type === "thread");
  if (threads.length && !failed.size) {
    doc.features = [imp, ...solidSteps, ...threads];
    const r2 = await eng.evaluate(doc);
    for (const s of r2.status) if (s.error && threads.some((t) => t.id === s.id)) failed.add(s.id);
  }
  return { failed, volumeOk };
}
