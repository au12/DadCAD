// The whole mesh → editable part conversion, with intelligent defaults instead of settings:
//   recognise faces → find fillets, chamfers, holes, threads → take them out of the mesh → rebuild the solid →
//   put them back as DadCAD steps and check, with DadCAD's own engine, that the result matches the mesh.
// Anything that doesn't go back on cleanly stays part of the solid, so the result always matches.
import { Engine } from "../kernel/engine";
import { newDoc, type Feature, type ImportFeature } from "../core/types";
import type { Units } from "../core/expr";
import { build, forgetPatches } from "./brep";
import { type Prepared, describeRegions, prepare } from "./convert";
import { defeature, recognise, type Excluded, type Recognised } from "./features";
import { Topo, volume as meshVolumeOf } from "./mesh";
import { regionAdjacency, triLabels } from "./segment";
import { toSteps, type StepInfo } from "./timeline";
import { threadVolumeDelta } from "./threads";
import { mark } from "./prof";
import { Nearest } from "./deviation";
import { turnedAxis, turnedProfile, turnedTree } from "./turned";
import { TripleMap, type V3, add, dot, scale, sub, unit } from "./la";
import { type Tree, mixedTrees, rebuildTree } from "./rebuild";
import { K, type Edge, type Shape } from "../kernel/geom";
import { stepBytes } from "../kernel/geom/wasmlib";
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
  /** the base came back as sketches and extrusions (or a revolve) instead of an imported solid */
  tree?: { kind: "extrude" | "layers" | "revolve"; sketches: number; cuts?: number; chamfers?: number };
  /** the tolerance it was rebuilt to (mm), and the one it would pick for itself */
  tol: number; autoTol: number;
  /** for the review: the mesh (welded), what each triangle came back as, and the mesh's corners the part misses */
  view?: MeshView;
}
/** each triangle's part in the result: a face of the solid, a step (fillet, chamfer, hole, pocket, thread), or facets */
export const enum Role { Face = 0, Step = 1, Facet = 2 }
export interface MeshView { V: Float32Array; F: Uint32Array; role: Uint8Array; off: Uint32Array }
export type ConvertResult =
  /** `step`: the rebuilt solid as a STEP file. `tree`: the steps that make it (sketches, extrusions…), used instead
   *  of importing it when given */
  | { kind: "solid"; step: Uint8Array; steps: Feature[]; tree?: Feature[]; report: ConvertReport }
  | { kind: "mesh"; reason: string; report: ConvertReport };

export type Progress = (stage: string, f: number) => void;

export async function meshToSolid(bytes: Uint8Array, name: string, opts: { units: Units; features?: boolean; tolerance?: number }, progress?: Progress): Promise<ConvertResult> {
  const T0 = Date.now();
  forgetPatches();
  const L = (globalThis as any).DBG || (globalThis as any).PIPEDBG ? (m: string) => console.log(`[m2s] ${m} at ${Date.now() - T0}ms`) : () => {};
  const p = prepare(bytes, name, progress, opts.tolerance);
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
    kept, gapsFilled: p.gapsFilled, warnings, tol: p.tol, autoTol: p.autoTol,
  });
  /** the review's picture: each triangle's part, from what was taken out as steps and what came back as facets */
  const view = (rec: Recognised | null, facets: Iterable<number>, off: number[]): MeshView => {
    const role = new Uint8Array(p.topo.nf);
    const step = new Set<number>(), bad = new Set(facets);
    if (rec) {
      rec.blends.forEach((b) => step.add(b.rid)); rec.corners.forEach((k) => step.add(k));
      rec.holes.forEach((h) => h.remove.forEach((r) => step.add(r))); rec.pockets.forEach((k) => k.remove.forEach((r) => step.add(r)));
      rec.threads.forEach((t) => step.add(t.rid));
    }
    const models = new Map(p.regions.map((r) => [r.id, r.model]));
    const Lb = triLabels(p.topo, p.regions);
    for (let t = 0; t < p.topo.nf; t++) role[t] = step.has(Lb[t]) ? Role.Step : bad.has(Lb[t]) || !models.get(Lb[t]) ? Role.Facet : Role.Face;
    return { V: Float32Array.from(p.topo.V), F: Uint32Array.from(p.topo.F), role, off: Uint32Array.from(off) };
  };
  // a turned part (the same all the way round one axis, threads aside): its profile spun round the axis, straight from
  // the mesh, the threads put back as steps — when it matches the mesh
  if (opts.features !== false && !(globalThis as any).M2S_NOTURN) {
    const t = await turnedPart(p, recognise(p.topo, p.regions, p.tol), opts.units, L);
    mark("turned");
    if (t) {
      const rep = report(t.faces, t.steps, 0);
      rep.tree = { kind: "revolve", sketches: 1 };
      // (every bit of it is the sketch's, curves included; the threads are steps)
      rep.view = view(null, [], t.off);
      for (let k = 0; k < rep.view.role.length; k++) rep.view.role[k] = t.threadTris.has(k) ? Role.Step : Role.Face;
      for (const s of t.steps) delete (s as any).threadRid;
      return { kind: "solid", step: t.step, steps: t.steps, tree: t.tree, report: rep };
    }
  }
  // a sculpture or a scan: almost nothing in it is a plane or a cylinder. Its freeform areas come back as a few
  // smooth patches when they can (a solid you can cut, drill and add to); a solid of thousands of facets helps nobody,
  // so if the patches don't take, it stays a mesh
  let loose = 0; for (const r of p.regions) if (!r.model) loose += r.tris.length;
  if (p.recognised < 0.4 || loose > 20000) {
    const reason = p.recognised < 0.4 ? "organic" : "detailed";
    if (p.topo.nf > 30000) return { kind: "mesh", reason, report: { ...report(0, [], 0), view: view(null, p.regions.map((r) => r.id), []) } };
    progress?.("Fitting smooth surfaces", 0.6);
    const b = buildBase(p, { blends: [], corners: [], holes: [], threads: [], pockets: [] }, 4000, 6000);
    if (!b || b.faces > 800) return { kind: "mesh", reason, report: { ...report(0, [], 0), view: view(null, p.regions.map((r) => r.id), []) } };
    warnings.push("The freeform areas came back as smooth surfaces, close to the mesh but not exact");
    return { kind: "solid", step: stepOf(b), steps: [], report: { ...report(b.faces, [], 0), view: view(null, b.discarded, []) } };
  }

  const none: Recognised = { blends: [], corners: [], holes: [], threads: [], pockets: [] };
  const exclude = { blends: new Set<number>(), holes: new Set<number>(), threads: new Set<number>(), pockets: new Set<number>() };
  // (for tests: blends to leave in the solid the first time round, as if they wouldn't go back on with the rest there)
  const keepFirst = (globalThis as any).M2S_KEEP_FIRST as ((b: { kind: string; size: number }) => boolean) | undefined;
  const find = (): Recognised => {
    if (opts.features === false) return none;
    const r = recognise(p.topo, p.regions, p.tol, exclude);
    if (!keepFirst) return r;
    for (const b of r.blends) if (keepFirst(b)) exclude.blends.add(b.rid);
    return { ...r, blends: r.blends.filter((b) => !keepFirst(b)) };
  };
  mark("misc");
  let rec = find();
  mark("recognise");
  const found = rec.blends.length + rec.holes.length + rec.pockets.length;
  progress?.("Building the solid", 0.72);
  L(`recognised: ${rec.blends.length} blends, ${rec.holes.length} holes, ${rec.threads.length} threads`);
  if ((globalThis as any).PIPEDBG) for (const b of rec.blends) L(`  blend ${b.rid} ${b.kind} ${b.size.toFixed(2)} supports ${b.supports.join(",")} (${b.supports.map((x) => p.regions.find((r) => r.id === x)?.model?.type).join(",")})`);
  let plainVolume: number | undefined;
  const solo = new Set<number>();
  const knownBad = new Set<number>();
  const hasThreads = p.regions.some((r) => r.model?.type === "thread");
  let adjMemo: ReturnType<typeof regionAdjacency> | null = null;
  const adj = () => (adjMemo ??= regionAdjacency(p.topo, triLabels(p.topo, p.regions)));
  let lastSig = "", lastBase: Base | null = null;
  let surfaceMemo: SurfaceCheck | null = null;
  const surface = (): SurfaceCheck => {
    if (surfaceMemo) return surfaceMemo;
    const skip = new Set<number>();
    for (const r of p.regions) if (r.model?.type === "thread") for (const v of p.topo.verts(r.tris)) skip.add(v);
    return (surfaceMemo = { topo: p.topo, skip, tol: p.tol, limit: Math.max(0.05, 6 * p.tol) });
  };
  /** the result from a checked round: the steps on their solid, and the sketches that make it if they can be found */
  async function finish(base: Base, steps: StepInfo[], check: Awaited<ReturnType<typeof validate>>, rec: Recognised): Promise<ConvertResult> {
      let feats = steps.map((s) => s.feature);
      let kept = found - rec.blends.length - rec.holes.length - rec.pockets.length;
      progress?.("Working out how it was drawn", 0.97);
      let tree = await treeFor(base.shape, feats, opts.units, check.volume, p.tol);
      mark("tree");
      L(`tree: ${tree ? tree.kind + ", " + tree.sketches + " sketches" : "none"}`);
      // fillets still in the solid (ones that weren't found, or wouldn't go back on, with the rest there) block the
      // sketches it was drawn from: take them off the rebuilt solid itself and put them back as steps of their own,
      // before the others — a fillet that rounds off another fillet's edge went on first when the part was drawn
      let cur = base, curP = p, curVolume = check.volume;
      for (let level = 0; !tree && opts.features !== false && level < 3 && Date.now() - T0 < STRIP_MS; level++) {
        const s = await stripLeftovers(curP, cur, feats, curVolume, exclude, opts.units, name, L, knownBad, surface());
        mark("strip");
        if (!s) break;
        L(`level ${level + 2}: ${s.rec.blends.length} more blends off, ${s.base.faces} faces, tree ${s.tree ? s.tree.kind : "none"}`);
        kept = Math.max(0, kept - s.rec.blends.filter((b) => exclude.blends.has(b.rid)).length);
        s.rec.blends.forEach((b) => exclude.blends.delete(b.rid));
        feats = [...s.steps, ...feats];
        cur = s.base; curP = s.p; curVolume = s.volume; tree = s.tree;
      }
      const rep = report(cur.faces, feats, kept);
      rep.view = view(rec, [...knownBad, ...base.discarded], check.off);
      if (tree) { rep.tree = { kind: tree.kind, sketches: tree.sketches, cuts: tree.cuts, chamfers: tree.chamfers }; rep.steps.chamfers += tree.chamfers ?? 0; }
      return { kind: "solid", step: stepOf(cur), steps: feats, ...(tree ? { tree: tree.features } : {}), report: rep };
    }
  // (the last round that checked out, before a face was made facets to bring the part onto the mesh: if that
  // doesn't build, this is the result — a fix to the surface never makes it worse)
  let good: { base: Base; steps: StepInfo[]; check: Awaited<ReturnType<typeof validate>>; rec: Recognised } | null = null;
  for (let round = 0; round < 8; round++) {
    const culprits = new Set<number>();
    // (the same features taken out as last round — only their steps split up to find one that failed — make the
    // same solid: it isn't built again)
    const sig = recSignature(rec);
    const base: Base | null = sig === lastSig && lastBase ? lastBase : buildBase(p, rec, undefined, undefined, knownBad, culprits);
    lastSig = sig; lastBase = base;
    // faces that failed with nothing taken out beside them fail every time: don't find that out again next round
    if (base) for (const r of base.discarded) {
      const removedNear = [...(adj().get(r)?.keys() ?? [])].some((n) => rec.blends.some((b) => b.rid === n) || rec.holes.some((h) => h.remove.includes(n)) || rec.pockets.some((pk) => pk.remove.includes(n)));
      if (!removedNear) knownBad.add(r);
    }
    if (base && (globalThis as any).SAVEBASE) (globalThis as any).SAVEBASE(stepOf(base), round);
    L(`built base: ${base ? base.faces + " faces" : "failed"}`);
    if (!base && good) { L("that didn't build: keeping the last round"); return finish(good.base, good.steps, good.check, good.rec); }
    if (!base) {
      if (!rec.blends.length && !rec.holes.length && !rec.pockets.length) break;
      // blends that left gaps when taken out: try again without them
      if (culprits.size && culprits.size < rec.blends.length) { L(`blends ${[...culprits].join(",")} left gaps: leaving them in`); culprits.forEach((b) => exclude.blends.add(b)); rec = find(); continue; }
      rec = { ...none, threads: rec.threads };
      continue;
    }
    // a face that wouldn't build once the blends beside it were taken out (it came back as facets): those blends
    // stay in the solid, and the rest are tried again
    if (base.discarded.length && (rec.blends.length || rec.holes.length || rec.pockets.length)) {
      const bad = new Set(base.discarded);
      const near = (rid: number) => bad.has(rid) || [...(adj().get(rid)?.keys() ?? [])].some((n) => bad.has(n));
      let more = 0;
      for (const b of rec.blends) if (near(b.rid) || b.supports.some((x) => bad.has(x))) { exclude.blends.add(b.rid); more++; }
      for (const h of rec.holes) if (h.remove.some(near) || h.openings.some((o) => bad.has(o))) { exclude.holes.add(h.remove[0]); more++; }
      for (const pk of rec.pockets) if (pk.remove.some(near) || bad.has(pk.opening)) { exclude.pockets.add(pk.floor); more++; }
      L(`faces ${base.discarded.join(",")} came back as facets: leaving ${more} blends / holes in`);
      if (more) { rec = find(); continue; }
    }
    // putting fillets back onto a solid of thousands of flat facets takes more memory than a browser tab has: such a
    // part comes back whole (its fillets part of the solid) instead
    if (base.faces > 4000 && (rec.blends.length || rec.holes.length || rec.pockets.length)) {
      warnings.push("Its fillets and holes stay part of the solid: the mesh is cut so finely that putting them back as steps would take too much memory");
      rec = { ...none, threads: [] };
      continue;
    }
    const steps = toSteps(BODY, rec, opts.units, p.tol, solo);
    progress?.("Checking the steps", Math.min(0.97, 0.85 + round * 0.03));
    // threads come back as their crest cylinder in the quick check: the solid then holds that much more
    let expected = p.meshVolume;
    if (hasThreads) {
      // the solid with every face as found (its thread too, as its crest) is what the steps have to give back; an
      // estimate of the crest's volume from the facets when that can't be built
      plainVolume ??= buildBase(p, { ...none, threads: [] })?.shape.volume() ?? NaN;
      if (Number.isFinite(plainVolume)) expected = plainVolume;
      else for (const th of rec.threads) { const r = p.regions.find((x) => x.id === th.rid); if (r && r.model?.type === "thread") expected += threadVolumeDelta(p.topo, r.tris, r.model); }
    }
    mark("steps");
    const check = await validate(base, steps.map((s) => s.feature), opts.units, name, expected, { ...surface(), loose: cornerSlack(p, rec) });
    mark("validate");
    if (good && (check.failed.size || !check.volumeOk)) { L("steps failed after making faces facets: keeping the last round"); return finish(good.base, good.steps, good.check, good.rec); }
    L(`validated: ${check.failed.size} failed, volume ${check.volumeOk ? "ok" : "off"}, ${check.off.length} corners off the surface; steps ${steps.map((s) => s.feature.name).join(", ")}`);
    if ((globalThis as any).PIPEDBG && check.off.length) {
      const L2 = triLabels(p.topo, p.regions), cnt = new Map<number, number>();
      const offV = new Set(check.off);
      const worst = new Map<number, number>();
      for (let t = 0; t < p.topo.nf; t++) for (let k = 0; k < 3; k++) if (offV.has(p.topo.F[3 * t + k])) { cnt.set(L2[t], (cnt.get(L2[t]) ?? 0) + 1); worst.set(L2[t], Math.max(worst.get(L2[t]) ?? 0, offDist.get(p.topo.F[3 * t + k]) ?? 0)); }
      const role = (r: number) => rec.blends.some((b) => b.rid === r) ? "blend" : rec.corners.includes(r) ? "corner" : rec.holes.some((h) => h.remove.includes(r)) ? "hole" : rec.pockets.some((k) => k.remove.includes(r)) ? "pocket" : "kept";
      L(`  off by region: ${[...cnt].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([r, n]) => `${r}:${role(r)}:${p.regions.find((x) => x.id === r)?.model?.type ?? "free"}:${n}:${(worst.get(r) ?? 0).toFixed(2)}`).join(" ")}`);
    }
    // only small fillets and chamfers that wouldn't go back on: leave their edges sharp rather than build the whole
    // part again to keep them (a second build and check can take as long as the first)
    if (check.failed.size && check.volumeOk) {
      const bad = steps.filter((s) => check.failed.has(s.feature.id));
      const blendOnly = bad.every((s) => s.blends.length && !s.holes.length && !s.threads.length && !(s.pockets ?? []).length);
      let lost = 0;
      if (blendOnly) for (const s of bad) for (const rid of s.blends) {
        const b = rec.blends.find((x) => x.rid === rid), r = p.regions.find((x) => x.id === rid);
        if (b && r) lost += 0.35 * p.topo.area(r.tris) * Math.max(b.size, b.size2 ?? 0);
      }
      // (on a part that's quick to check, the edges are tried one by one first: on a slow one, a second round costs as
      // much as the first, for a few tenths of a millimetre)
      const tried = bad.every((s) => s.blends.length === 1 || s.blends.every((b) => solo.has(b)));
      if (blendOnly && lost <= 0.001 * p.meshVolume && (tried || Date.now() - T0 > 15000)) {
        const n = bad.reduce((k, s) => k + s.blends.length, 0);
        warnings.push(`${n === 1 ? "One small rounded or bevelled edge" : `${n} small rounded or bevelled edges`} wouldn't go back on as a step, so ${n === 1 ? "it's" : "they're"} left sharp`);
        L(`dropping ${n} small blends that failed (about ${lost.toFixed(2)} mm³)`);
        for (const s of bad) s.blends.forEach((b) => exclude.blends.add(b));
        steps.splice(0, steps.length, ...steps.filter((s) => !check.failed.has(s.feature.id)));
        check.failed.clear();
      }
    }
    if (check.failed.size) {
      // a step of several edges that failed is tried again edge by edge, to find the one that won't go; the ones
      // that wouldn't go back on stay in the solid instead; try again without them
      let split = 0;
      for (const s of steps) {
        if (!check.failed.has(s.feature.id)) continue;
        const parts = [...s.blends, ...(s.pockets ?? [])];
        if (parts.length > 1 && parts.some((b) => !solo.has(b))) { parts.forEach((b) => solo.add(b)); split++; }
      }
      // (not on a part that's taken long already: there, the whole step stays in the solid)
      if (split && Date.now() - T0 < 45000) { L(`${split} steps failed: trying their edges one by one`); continue; }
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
    // off the mesh's surface somewhere (the volume can hold while a corner is wrong both ways): a feature taken out
    // there, or beside a kept face that's off, stays in the solid; a kept face that's off with nothing taken out
    // beside it is rebuilt from the mesh's own facets, there and nowhere else — the part never comes back worse than
    // the mesh it came from
    if (check.off.length >= 2 && round < 7 && Date.now() - T0 < SURFACE_MS) {
      const fix = offCauses(p, rec, check.off, adj());
      if (fix.blends.size || fix.holes.size || fix.pockets.size || fix.regions.size) {
        L(`${check.off.length} points off the mesh: leaving ${fix.blends.size + fix.holes.size + fix.pockets.size} features in, ${fix.regions.size} faces as facets`);
        fix.blends.forEach((b) => exclude.blends.add(b));
        fix.holes.forEach((h) => exclude.holes.add(h));
        fix.pockets.forEach((k) => exclude.pockets.add(k));
        fix.regions.forEach((r) => knownBad.add(r));
        if (fix.regions.size) lastSig = "";
        // (fewer points off than this round, or it's not kept: a round that checks out but sits a little off the mesh
        // beats none)
        if (!good || check.off.length < good.check.off.length) good = { base, steps, check, rec };
        rec = find();
        continue;
      }
    }
    return finish(base, steps, check, rec);
  }
  if (good) return finish(good.base, good.steps, good.check, good.rec);
  // last resort: the plain rebuilt solid
  const plain = buildBase(p, { blends: [], corners: [], holes: [], threads: [], pockets: [] });
  if (!plain) return { kind: "mesh", reason: "failed", report: { ...report(0, [], found), view: view(null, p.regions.map((r) => r.id), []) } };
  const tree = await treeFor(plain.shape, [], opts.units, NaN, p.tol);
  const rep = report(plain.faces, [], found);
  rep.view = view(null, plain.discarded, []);
  if (tree) { rep.tree = { kind: tree.kind, sketches: tree.sketches, cuts: tree.cuts, chamfers: tree.chamfers }; rep.steps.chamfers += tree.chamfers ?? 0; }
  return { kind: "solid", step: stepOf(plain), steps: [], ...(tree ? { tree: tree.features } : {}), report: rep };
}

/**
 * The base as the steps that would have made it (see rebuild.ts), if they make exactly the same solid — checked with
 * DadCAD's own engine, alone and then with the fillets, holes and threads on top (`withSteps`: the volume those gave
 * on the imported solid).
 */
async function treeFor(shape: Shape, steps: Feature[], units: Units, withSteps: number, tol: number) {
  const D = (globalThis as any).DBG || (globalThis as any).TREEDBG ? (...m: any[]) => console.log("  tree:", ...m) : () => {};
  try {
    const one = rebuildTree(shape, units, BODY);
    // (when the part doesn't all run one way: a main body and the pieces added to it or cut from it, best first)
    const candidates = one ? [one] : mixedTrees(shape, units, BODY);
    if (!candidates.length) { D("no decomposition"); return null; }
    for (const tree of candidates) if (await treeHolds(tree)) return tree;
    return null;
    async function treeHolds(tree: Tree): Promise<boolean> {
      const eng = new Engine("preview"); eng.meshes = false;
      const doc = newDoc("tree", units);
      doc.features = tree.features;
      const r = await eng.evaluate(doc);
      const bad = r.status.filter((s) => s.error || s.warning);
      if (bad.length) { D("steps failed", bad.map((b) => `${b.id}: ${b.error ?? b.warning}`).join("; ")); return false; }
      const made = (eng as any).state.get(BODY)?.shape as Shape | undefined;
      if (!made) { D("no body"); return false; }
      const v0 = shape.volume(), v1 = made.volume();
      // the steps make the ideal shape; the imported solid's edges were fitted to the mesh, within its tolerance (a few
      // of them, where the faces were fitted to a coarsely cut mesh — SMLib's own exports — or the section came back
      // as a spline: the surface check below is what says it's the same part)
      const tolV = Math.max(1e-5 * v0, 2 * tol * shape.area(), 1e-3);
      if (!(Math.abs(v1 - v0) <= tolV)) { D("volume", v1, "vs", v0); return false; }
      // the very same solid, not just as much of it (a mirrored sketch would hold as much): every bit of each surface
      // lies on the other. (Not by booleans: on faces that lie on one another they're unreliable.)
      const gap = Math.max(farthest(made, shape), farthest(shape, made));
      if (!(gap <= Math.max(20 * tol, 0.02))) { D("differs by", gap); return false; }
      if (steps.length) {
        const solidSteps = plainSteps(steps);
        doc.features = [...tree.features, ...solidSteps];
        const r2 = await eng.evaluate(doc);
        if (r2.status.some((s) => s.error || s.warning)) { D("steps on it failed", r2.status.filter((s) => s.error || s.warning).map((s) => s.error ?? s.warning).join("; ")); return false; }
        const v2 = bodyVolume(eng);
        if (Number.isFinite(withSteps) && !(Math.abs(v2 - withSteps) <= Math.max(1e-4 * withSteps, tolV * 2))) { D("with steps", v2, "vs", withSteps); return false; }
        if (steps.some(isThreaded)) {
          doc.features = [...tree.features, ...steps];
          const r3 = await eng.evaluate(doc);
          if (r3.status.some((s) => s.error)) { D("threads failed"); return false; }
        }
      }
      return true;
    }
  } catch (e: any) { D("threw", e?.message ?? e); return null; }
}

interface Base { shape: Shape; step?: Uint8Array; faces: number; discarded: number[]; mesh: { V: Float64Array; F: Int32Array; L: Int32Array; solidOf: Int32Array } }
/**
 * Where fillets meet, the corner is the modeller's own: DadCAD's fillets round it their way, the file's CAD program its
 * way (SolidWorks' setback corners, say), and both are the same part. The mesh's corners on a corner taken out, and on
 * the fillets that meet there, may be off by a fifth of the fillet's size.
 */
function cornerSlack(p: Prepared, rec: Recognised): Map<number, number> {
  const out = new Map<number, number>();
  if (!rec.corners.length) return out;
  const L = triLabels(p.topo, p.regions);
  const size = new Map<number, number>();
  for (const b of rec.blends) size.set(b.rid, Math.max(b.size, b.size2 ?? 0));
  const adj = regionAdjacency(p.topo, L);
  // (a corner's pieces together: the biggest fillet meeting any of them)
  const isCorner = new Set(rec.corners), seen = new Set<number>();
  for (const k0 of rec.corners) {
    if (seen.has(k0)) continue;
    const group = [k0]; seen.add(k0);
    for (let i = 0; i < group.length; i++) for (const n of adj.get(group[i])?.keys() ?? []) if (isCorner.has(n) && !seen.has(n)) { seen.add(n); group.push(n); }
    const s = Math.max(0, ...group.flatMap((k) => [...(adj.get(k)?.keys() ?? [])].map((n) => (isCorner.has(n) ? 0 : size.get(n) ?? 0))));
    if (s) for (const k of group) size.set(k, s);
  }
  // (a fillet's own points only within a fillet's width or so of a corner it meets: along its length it has to fit)
  const cell = 2 * Math.max(...size.values());
  const key = (q: V3) => `${Math.floor(q[0] / cell)},${Math.floor(q[1] / cell)},${Math.floor(q[2] / cell)}`;
  const cornerPts = new Map<string, V3[]>();
  for (const k of rec.corners) for (const v of p.topo.verts(p.regions.find((r) => r.id === k)!.tris)) {
    const q = p.topo.vertex(v) as V3; const kk = key(q); (cornerPts.get(kk) ?? cornerPts.set(kk, []).get(kk)!).push(q);
  }
  const nearCorner = (q: V3, d: number) => {
    const i = [0, 1, 2].map((a) => Math.floor(q[a] / cell));
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++)
      for (const c of cornerPts.get(`${i[0] + x},${i[1] + y},${i[2] + z}`) ?? []) if (Math.hypot(c[0] - q[0], c[1] - q[1], c[2] - q[2]) < d) return true;
    return false;
  };
  for (let t = 0; t < p.topo.nf; t++) {
    const s = size.get(L[t]);
    if (!s) continue;
    const onCorner = isCorner.has(L[t]);
    for (let k = 0; k < 3; k++) {
      const v = p.topo.F[3 * t + k];
      if (out.has(v)) continue;
      if (onCorner || nearCorner(p.topo.vertex(v) as V3, 2 * s)) out.set(v, 0.2 * s);
    }
  }
  return out;
}

/**
 * A turned part rebuilt as its profile spun round its axis, with its threads as steps (see turned.ts), checked like
 * any other: it builds, its volume is the mesh's (the threads' teeth aside), and the mesh's corners lie on it.
 */
async function turnedPart(p: Prepared, rec: Recognised, units: Units, L: (m: string) => void) {
  const ax = turnedAxis(p.topo, p.regions, p.tol);
  if (!ax) return null;
  const prof = turnedProfile(p.topo, p.regions, ax, p.tol);
  if (!prof) { L("turned: no profile"); return null; }
  const tree = turnedTree(prof, p.tol, units, BODY);
  if (!tree) { L("turned: no sketch"); return null; }
  L(`turned: ${prof.loops.length} loops, ${tree.pieces} pieces (${tree.splines} splines)`);
  // (each thread picked on its crest, where the profile now has it: the mesh's own point can be down a tooth)
  const crestThreads = rec.threads.map((th) => {
    const m: any = p.regions.find((x) => x.id === th.rid)?.model;
    if (m?.type !== "thread") return th;
    const d = sub(th.point, ax.o), h = dot(d, ax.a), rad = unit(sub(d, scale(ax.a, h)));
    const r0 = m.internal ? m.minor / 2 : m.major / 2;
    return { ...th, point: add(add(ax.o, scale(ax.a, h)), scale(rad, r0)), normal: m.internal ? scale(rad, -1) : rad };
  });
  // (and those found in the profile, where the thread finder missed them)
  for (const th of prof.threads) crestThreads.push({ rid: -1, internal: th.internal, designation: null, major: 2 * th.rmax, pitch: th.pitch, leftHand: th.leftHand, point: th.point, normal: th.normal });
  const threads = toSteps(BODY, { blends: [], corners: [], holes: [], threads: crestThreads, pockets: [] }, units, p.tol);
  const eng = new Engine("preview"); eng.meshes = false;
  const doc = newDoc("check", units);
  doc.features = [...tree.features, ...plainSteps(threads.map((s) => s.feature))];
  const r = await eng.evaluate(doc);
  const err = r.status.find((s) => s.error && !threads.some((t) => t.feature.id === s.id));
  if (err) {
    L(`turned: ${err.error}`);
    if ((globalThis as any).TURNOUT) (globalThis as any).TURNOUT(tree.features[0]);
    return null;
  }
  let expected = p.meshVolume;
  for (const th of rec.threads) { const reg = p.regions.find((x) => x.id === th.rid); if (reg && reg.model?.type === "thread") expected += threadVolumeDelta(p.topo, reg.tris, reg.model); }
  // (a thread found in the profile: its teeth fill about half the ring between its crests and roots)
  for (const th of prof.threads) expected += 0.5 * Math.PI * (th.rmax ** 2 - th.rmin ** 2) * (th.h1 - th.h0 + th.pitch);
  const v = bodyVolume(eng);
  const shape = (eng as any).state.get(BODY)?.shape as Shape | undefined;
  if (!shape) return null;
  const area = shape.area();
  if ((globalThis as any).PIPEDBG) L(`turned faces: ${shape.faces.map((f) => f.geomType).join(",")}; thread at ${crestThreads.map((t) => { const d = sub(t.point, ax.o), h = dot(d, ax.a); return `${h.toFixed(2)},${Math.hypot(...sub(d, scale(ax.a, h))).toFixed(3)}`; }).join(" ")}`);
  const slack = Math.max(5e-3 * expected, 2 * Math.max(2 * p.tol, 0.01) * area);
  if (!(Math.abs(v - expected) <= slack)) { L(`turned: volume ${v.toFixed(1)} vs ${expected.toFixed(1)}`); return null; }
  const skip = new Set<number>();
  for (const reg of p.regions) if (reg.model?.type === "thread") for (const x of p.topo.verts(reg.tris)) skip.add(x);
  // (the profile's threads: every point in their band, between their roots and a little past their crests)
  const threadTris = new Set<number>();
  if (prof.threads.length) {
    const inBand = (v: number) => {
      const d = sub(p.topo.vertex(v) as V3, ax.o), h = dot(d, ax.a), r = Math.hypot(...sub(d, scale(ax.a, h)));
      return prof.threads.some((th) => h >= th.h0 - th.pitch && h <= th.h1 + th.pitch && r >= th.rmin - 0.2 * th.pitch && r <= th.rmax + 0.2 * th.pitch);
    };
    for (let v = 0; v < p.topo.V.length / 3; v++) if (inBand(v)) skip.add(v);
    for (let k = 0; k < p.topo.nf; k++) if (skip.has(p.topo.F[3 * k]) && skip.has(p.topo.F[3 * k + 1]) && skip.has(p.topo.F[3 * k + 2])) threadTris.add(k);
  }
  for (const reg of p.regions) if (reg.model?.type === "thread") for (const k of reg.tris) threadTris.add(k);
  const off = offMesh(eng, { topo: p.topo, skip, tol: p.tol, limit: Math.max(0.05, 6 * p.tol) });
  if (off.length > Math.max(2, 1e-3 * p.topo.V.length / 3)) {
    if ((globalThis as any).PIPEDBG) { const c = new Map<string, number>(); for (const v of off) { const d = sub(p.topo.vertex(v) as V3, ax.o), h = dot(d, ax.a); const k = `${h.toFixed(1)},${Math.hypot(...sub(d, scale(ax.a, h))).toFixed(1)}`; c.set(k, (c.get(k) ?? 0) + 1); } L(`turned off at (along, out): ${[...c].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, n]) => `${k}:${n}`).join(" ")}`); }
    L(`turned: ${off.length} points off the mesh`); return null;
  }
  // the threads, cut for real: those that won't go on are left off (the part is still the turned part)
  doc.features = [...tree.features, ...threads.map((s) => s.feature)];
  const r2 = await eng.evaluate(doc);
  const ok = threads.filter((t) => !r2.status.find((s) => s.id === t.feature.id && s.error));
  for (const s of r2.status) if (s.error) L(`turned: ${threads.find((t) => t.feature.id === s.id)?.feature.name ?? s.id} failed: ${s.error}`);
  // (a thread that won't go on leaves the part off the mesh by its teeth: then it isn't this part)
  if (ok.length < threads.length) return null;
  return {
    // (its faces as a person counts them: one for each piece of the profile off the axis — the kernel cuts each swept
    // face into a few)
    tree: tree.features, faces: profileFaces(tree.features[0] as any), step: stepBytes(shape, "import"), off, threadTris,
    steps: ok.map((t) => ({ ...t.feature, threadRid: t.threads[0] }) as unknown as Feature),
  };
}

/** the faces a profile sketch sweeps: its pieces, less the ones lying along the axis (its x axis) */
function profileFaces(sk: { points: { id: string; x: number; y: number }[]; entities: any[] }): number {
  const P = new Map(sk.points.map((q) => [q.id, q]));
  return sk.entities.filter((e) => !(e.kind === "line" && Math.abs(P.get(e.p1)!.y) < 1e-6 && Math.abs(P.get(e.p2)!.y) < 1e-6)).length;
}

/** how long into a conversion another round to bring a part that's off the mesh's surface back onto it is worth starting */
const SURFACE_MS = 90000;

/**
 * What to change where the built part is off the mesh's surface (`off`: the mesh's corners it misses). A corner that
 * lies on a feature taken out of the solid (a fillet, a corner where fillets meet, a hole, a pocket) says that feature
 * doesn't go back on as it was: it stays in the solid. A corner only on kept faces says one of them is off (fitted to a
 * few scraps of facets, say): it's rebuilt from the facets, and any feature taken out beside it (which moved its edge)
 * stays in. A face or feature needs two corners off to count.
 */
function offCauses(p: Prepared, rec: Recognised, off: number[], adj: ReturnType<typeof regionAdjacency>) {
  const L = triLabels(p.topo, p.regions);
  const offV = new Set(off);
  const hits = new Map<number, Set<number>>();
  for (let t = 0; t < p.topo.nf; t++) for (let k = 0; k < 3; k++) {
    const v = p.topo.F[3 * t + k];
    if (offV.has(v)) { let h = hits.get(L[t]); if (!h) hits.set(L[t], (h = new Set())); h.add(v); }
  }
  // (which feature each region taken out belongs to; a corner goes with the fillets that meet there)
  const owner = new Map<number, { blend?: number; hole?: number; pocket?: number }[]>();
  const own = (r: number, o: { blend?: number; hole?: number; pocket?: number }) => { const l = owner.get(r) ?? []; l.push(o); owner.set(r, l); };
  for (const b of rec.blends) own(b.rid, { blend: b.rid });
  const blendIds = new Set(rec.blends.map((b) => b.rid));
  for (const k of rec.corners) for (const n of adj.get(k)?.keys() ?? []) if (blendIds.has(n)) own(k, { blend: n });
  for (const h of rec.holes) for (const r of h.remove) own(r, { hole: h.remove[0] });
  for (const pk of rec.pockets) for (const r of pk.remove) own(r, { pocket: pk.floor });
  const out = { blends: new Set<number>(), holes: new Set<number>(), pockets: new Set<number>(), regions: new Set<number>() };
  const take = (o: { blend?: number; hole?: number; pocket?: number }) => { if (o.blend != null) out.blends.add(o.blend); if (o.hole != null) out.holes.add(o.hole); if (o.pocket != null) out.pockets.add(o.pocket); };
  for (const [r, vs] of hits) {
    if (vs.size < 2) continue;
    const mine = owner.get(r);
    if (mine) { mine.forEach(take); continue; }
    if (p.regions.find((x) => x.id === r)?.model?.type === "thread") continue;
    // (both at once: the features beside it stay in, and it's rebuilt from its facets — waiting a round to see whether
    // keeping them in was enough costs a whole build and check)
    [...(adj.get(r)?.keys() ?? [])].flatMap((n) => owner.get(n) ?? []).forEach(take);
    out.regions.add(r);
  }
  return out;
}

/** how long into a conversion stripping leftover fillets off the rebuilt solid is still worth starting */
const STRIP_MS = 60000;

/** the rebuilt solid's mesh (its features taken out) as a mesh to recognise features on again, its faces as they were */
function fromBase(p: Prepared, b: Base): Prepared {
  const { V, F, L, solidOf } = b.mesh;
  const topo = new Topo({ V, F });
  const byId = new Map(p.regions.map((r) => [r.id, r]));
  const tris = new Map<number, number[]>();
  for (let t = 0; t < L.length; t++) (tris.get(L[t]) ?? tris.set(L[t], []).get(L[t])!).push(t);
  const regions = [...tris].map(([id, ts]) => {
    const r = byId.get(id);
    return r ? { ...r, tris: ts } : { id, tris: ts, model: null, kind: "freeform", groups: 1 } as any;
  });
  const solidOfPiece = new Int32Array(topo.nBodies);
  for (let t = 0; t < topo.nf; t++) solidOfPiece[topo.body[t]] = solidOf[t];
  return { ...p, topo, regions, solidOfPiece, meshVolume: Math.abs(meshVolumeOf(V, F)) };
}

/**
 * One more level of features off the rebuilt solid: found on the mesh it was built from (every face of it known
 * exactly), taken out, the solid built again without them, and put back as steps ahead of `after`. Only if all of
 * that gives back the very same part (`volume`: what the solid and `after` made); null otherwise.
 */
async function stripLeftovers(p: Prepared, base: Base, after: Feature[], volume: number, excluded: Excluded, units: Units, name: string, L: (m: string) => void, knownBad: Set<number>, surface: SurfaceCheck) {
  const p2 = fromBase(p, base);
  // (faces that came back as facets then would again)
  const bad0 = new Set([...knownBad, ...base.discarded]);
  // fillets and chamfers only: threads are put back already, and holes and pockets that wouldn't go on wouldn't now
  const ex: Excluded = {
    blends: new Set(), holes: new Set(excluded.holes), pockets: new Set(excluded.pockets),
    threads: new Set(p2.regions.filter((r) => r.model?.type === "thread").map((r) => r.id)),
  };
  const solo = new Set<number>();
  let adjMemo: ReturnType<typeof regionAdjacency> | null = null;
  const adj = () => (adjMemo ??= regionAdjacency(p2.topo, triLabels(p2.topo, p2.regions)));
  const v1 = base.shape.volume();
  for (let round = 0; round < 4; round++) {
    const rec: Recognised = { ...recognise(p2.topo, p2.regions, p2.tol, ex), holes: [], threads: [], pockets: [] };
    if (!rec.blends.length) { L("strip: nothing more found"); return null; }
    const culprits = new Set<number>();
    const b2 = buildBase(p2, rec, undefined, undefined, bad0, culprits);
    if (!b2 && culprits.size && culprits.size < rec.blends.length) { culprits.forEach((b) => ex.blends.add(b)); continue; }
    if (!b2) { L("strip: base failed"); return null; }
    const fresh = b2.discarded.filter((r) => !bad0.has(r));
    if (fresh.length) {
      const bad = new Set(fresh);
      const near = (rid: number) => bad.has(rid) || [...(adj().get(rid)?.keys() ?? [])].some((n) => bad.has(n));
      let more = 0;
      for (const b of rec.blends) if (near(b.rid) || b.supports.some((x) => bad.has(x))) { ex.blends.add(b.rid); more++; }
      L(`strip: faces ${fresh.join(",")} came back as facets`);
      if (more) continue;
      return null;
    }
    if (b2.faces >= base.faces) { L("strip: no fewer faces"); return null; }
    const steps = toSteps(BODY, rec, units, p2.tol, solo);
    const feats = steps.map((s) => s.feature);
    // first just these fillets on the new solid, which has to give back the old one (quick: a few steps), then
    // every step after them too
    const quick = await validate(b2, feats, units, name, v1);
    L(`strip: ${rec.blends.length} blends, ${quick.failed.size} failed, volume ${quick.volume.toFixed(2)} vs ${v1.toFixed(2)}`);
    if (quick.failed.size) {
      for (const s of steps) {
        if (!quick.failed.has(s.feature.id)) continue;
        if (s.blends.length > 1 && s.blends.some((b) => !solo.has(b))) { s.blends.forEach((b) => solo.add(b)); continue; }
        s.blends.forEach((b) => ex.blends.add(b));
      }
      continue;
    }
    if (!(Math.abs(quick.volume - v1) <= Math.max(1e-3 * v1, 0.5))) return null;
    // (and on the original mesh's surface, as the first build was)
    const check = await validate(b2, [...feats, ...after], units, name, volume, surface);
    if (check.failed.size || !(Math.abs(check.volume - volume) <= Math.max(1e-3 * volume, 0.5))) { L("strip: the steps after them won't go on"); return null; }
    if (check.off.length >= 2) { L(`strip: ${check.off.length} points off the mesh`); return null; }
    const tree = await treeFor(b2.shape, [...feats, ...after], units, check.volume, p2.tol);
    return { base: b2, p: p2, steps: feats, rec, tree, volume: check.volume };
  }
  return null;
}

function buildBase(p: Prepared, rec: Recognised, maxFacets?: number, patchMs?: number, knownBad?: Iterable<number>, culprits?: Set<number>): Base | null {
  let V = p.topo.V, F = p.topo.F, L = triLabels(p.topo, p.regions);
  if (rec.blends.length || rec.holes.length || rec.pockets.length) {
    mark("misc");
    const d = defeature(p.topo, p.regions, p.tol, rec.blends, rec.corners, rec.holes, rec.pockets, culprits);
    mark("defeature");
    if (!d) return null;
    V = d.mesh.V; F = d.mesh.F; L = d.labels;
    (globalThis as any).M2S_SAVEMESH?.(V, F, L);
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
  const res = build({ V, F, L, models, shellOf, solidOf, tol: p.tol, scale: p.topo.scale, patchMs, discarded: knownBad, maxFacets: maxFacets ?? Math.max(20000, looseTris, Math.round(0.2 * F.length / 3)) });
  mark("brep");
  if (!res.shape || !res.solids) { res.shape?.delete(); return null; }
  return { shape: res.shape, faces: res.shape.faces.length, discarded: [...res.discarded], mesh: { V: V as Float64Array, F: F as Int32Array, L: L as Int32Array, solidOf } };
}
/** the rebuilt solid as a STEP file (written once) */
function stepOf(b: Base): Uint8Array { return (b.step ??= stepBytes(b.shape, "import")); }

/** how far the farthest of a few hundred points spread over a's surface lies from b's */
function farthest(a: Shape, b: Shape): number {
  const m = a.mesh({ tolerance: 0.05, angularTolerance: 0.3 });
  const V = m.vertices, n = V.length / 3, step = Math.max(1, Math.floor(n / 300));
  let worst = 0;
  for (let i = 0; i < n; i += step) {
    const v = K.vertex([V[3 * i], V[3 * i + 1], V[3 * i + 2]]);
    try { worst = Math.max(worst, K.distance(v, b)); } finally { v.delete(); }
  }
  return worst;
}

async function extendFailedBlends(eng: Engine, doc: ReturnType<typeof newDoc>, imp: ImportFeature, steps: Feature[], failed: Set<string>): Promise<boolean> {
  const bad = steps.filter((s) => failed.has(s.id) && (s.type === "fillet" || s.type === "chamfer") && (s as any).edges?.length) as any[];
  if (!bad.length || bad.length > 6) return false;
  doc.features = [imp];
  await eng.evaluate(doc);
  const base = (eng as any).state.get(BODY)?.shape as Shape | undefined;
  if (!base) return false;
  const edges = base.edges, faces = base.faces;
  const near = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-4;
  let any = false;
  for (const st of bad) {
    const chain: Edge[] = [];
    for (const e of st.edges as { p: [number, number, number] }[]) {
      const v = K.vertex(e.p);
      let best: Edge | null = null, bd = Infinity;
      for (const ed of edges) { const d = K.distance(v, ed); if (d < bd) { bd = d; best = ed; } }
      if (!best || bd > 1e-3) { chain.length = 0; break; }
      if (!chain.some((c) => c.isSame(best!))) chain.push(best);
    }
    if (!chain.length) continue;
    // the face every edge of the chain lies on, and the chain's two ends (points only one of its edges reaches)
    const floor = faces.find((f) => chain.every((e) => f.edges.some((fe) => fe.isSame(e))));
    if (!floor) continue;
    const pts = chain.flatMap((e) => [e.startPoint, e.endPoint]);
    const ends = pts.filter((p) => pts.filter((q) => near(p, q)).length === 1);
    const extra = floor.edges.filter((fe) => !chain.some((e) => e.isSame(fe)) && ends.some((p) => near(fe.startPoint, p) || near(fe.endPoint, p)));
    if (!extra.length) continue;
    const tryStep = { ...st, edges: [...st.edges, ...extra.map((e) => ({ body: BODY, p: e.pointAt(0.5) }))] };
    doc.features = [imp, tryStep];
    const r = await eng.evaluate(doc);
    const stt = r.status.find((x) => x.id === st.id);
    if (stt && !stt.error && !stt.warning) { st.edges = tryStep.edges; any = true; }
  }
  return any;
}

const isThreaded = (s: Feature) => s.type === "thread" || (s.type === "hole" && s.tapped);
/**
 * The steps as the volume check sees them: threads left off (the solid has them at their crest) and tapped holes
 * plain, at the size the mesh has them — DadCAD's own thread is cut to its standard, not to the printed one.
 */
function plainSteps(steps: Feature[]): Feature[] {
  return steps.filter((s) => s.type !== "thread").map((s) => (s.type === "hole" && s.tapped ? { ...s, tapped: false } : s));
}

export function b64(u8: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

/** put the steps on the rebuilt solid with DadCAD's own engine: which fail, and does the result match the mesh? */
async function validate(base: Base, steps: Feature[], units: Units, name: string, meshVolume: number, surface?: SurfaceCheck): Promise<{ failed: Set<string>; volumeOk: boolean; volume: number; off: number[] }> {
  const eng = new Engine("preview"); eng.meshes = false;
  const doc = newDoc("check", units);
  const imp: ImportFeature = { id: BODY, name: "Import", type: "import", format: "step", fileName: name, data: b64(stepOf(base)) };
  // (the engine reads the solid back from the file the import step keeps, as the app does — a ball's seam can come
  // back elsewhere, and a fillet that goes on in memory can fail on the part you get; it keeps what it read for the
  // next check of the same solid)
  // threads are drawn on plain cylinders in the quick engine: check the shape without them, then that they go on
  const solidSteps = plainSteps(steps);
  doc.features = [imp, ...solidSteps];
  const failed = new Set<string>();
  const r = await eng.evaluate(doc);
  if ((globalThis as any).PIPEDBG) console.log("   validate times:", r.status.map((s) => `${(steps.find((x) => x.id === s.id)?.name ?? s.id).slice(0, 18)} ${Math.round(s.ms)}`).join(", "));
  for (const s of r.status) if ((s.error || s.warning) && s.id !== BODY) {
    failed.add(s.id);
    if ((globalThis as any).PIPEDBG) console.log("   step failed:", steps.find((x) => x.id === s.id)?.name, s.error ?? s.warning, JSON.stringify((steps.find((x) => x.id === s.id) as any)?.edges ?? "").slice(0, 200));
  }
  if (r.status.find((s) => s.id === BODY)?.error) return { failed: new Set(steps.map((s) => s.id)), volumeOk: false, volume: NaN, off: [] };
  // a fillet that won't go on where its round runs on past the edges found for it (round a clip, on down its neck):
  // tried again with the edges it runs into at its ends, along the same face
  if (await extendFailedBlends(eng, doc, imp, solidSteps, failed)) {
    doc.features = [imp, ...solidSteps];
    const r2 = await eng.evaluate(doc);
    failed.clear();
    for (const s of r2.status) if ((s.error || s.warning) && s.id !== BODY) failed.add(s.id);
  }
  let volumeOk = true, volume = NaN;
  {
    // (with any steps that failed left off: the engine leaves the part as it was before them)
    const v = bodyVolume(eng);
    volume = v;
    volumeOk = Math.abs(v - meshVolume) <= Math.max(0.004 * meshVolume, 0.5);
    if ((globalThis as any).DBG || (globalThis as any).PIPEDBG) {
      console.log("validate: volume", v, "mesh", meshVolume, volumeOk);
      if (!volumeOk) for (let k = 0; k <= solidSteps.length; k++) {
        doc.features = [imp, ...solidSteps.slice(0, k)];
        await eng.evaluate(doc);
        console.log("   after", k, k ? solidSteps[k - 1].name : "base", bodyVolume(eng).toFixed(2), JSON.stringify(solidSteps[k - 1] ?? {}).slice(0, 400));
      }
    }
  }
  // the surface, not just the volume: a corner rebuilt wrong both ways holds as much as the mesh does
  const off = surface && volumeOk && !(globalThis as any).M2S_NOSURFACE ? offMesh(eng, surface) : [];
  const threads = steps.filter(isThreaded);
  if (threads.length) {
    doc.features = [imp, ...steps.filter((s) => !failed.has(s.id))];
    const r2 = await eng.evaluate(doc);
    for (const s of r2.status) if (s.error && threads.some((t) => t.id === s.id)) failed.add(s.id);
  }
  return { failed, volumeOk, volume, off };
}

/** what the surface check measures: the mesh's own corners (on the part's true surface), and how far off counts */
interface SurfaceCheck { topo: Topo; skip: Set<number>; limit: number; tol: number; loose?: Map<number, number> }
/**
 * The mesh's corners farther from the built part than `limit`. The corners lie on the surface the part was drawn
 * with; the built part is meshed finely and measured against them (its own triangles cut across rounds by up to its
 * meshing tolerance, which the limit allows for). Corners on a thread are skipped: a thread drawn by DadCAD differs
 * from the file's by a little everywhere, and its volume is checked instead.
 */
const offDist = new Map<number, number>();
function offMesh(eng: Engine, s: SurfaceCheck): number[] {
  const shape = (eng as any).state.get(BODY)?.shape as Shape | undefined;
  if (!shape) return [];
  const t0 = Date.now();
  // (meshed to a third of the limit, which the limit then allows for, and finely by angle: a small face meshed coarsely
  // is only its edges, which are right where its middle isn't)
  const mt = Math.max(s.tol, s.limit / 3);
  const m = shape.mesh({ tolerance: mt, angularTolerance: 0.15 });
  const t1 = Date.now();
  const near = new Nearest({ V: m.vertices, F: m.triangles });
  const t2 = Date.now();
  const out: number[] = [];
  const T = s.topo;
  for (let v = 0; v < T.V.length / 3; v++) {
    if (s.skip.has(v)) continue;
    if (!near.within(T.vertex(v), Math.max(s.limit, s.loose?.get(v) ?? 0) + mt)) { out.push(v); if ((globalThis as any).PIPEDBG) offDist.set(v, near.distance(T.vertex(v), 10)); }
  }
  if ((globalThis as any).PIPEDBG) console.log(`   surface check: mesh ${t1 - t0} ms (${m.triangles.length / 3} triangles), grid ${t2 - t1} ms, ${T.V.length / 3} corners ${Date.now() - t2} ms`);
  return out;
}

/** the rebuilt body's volume as the engine left it (just that: no area or centre of mass, which cost as much again) */
function bodyVolume(eng: Engine): number {
  const s = (eng as any).state.get(BODY)?.shape as Shape | undefined;
  try { return s ? s.volume() : 0; } catch { return NaN; }
}

/** what a recognition takes out, as a key: the same key, the same rebuilt solid */
function recSignature(r: Recognised): string {
  return [r.blends.map((b) => b.rid).sort((a, b) => a - b).join(","), r.corners.slice().sort((a, b) => a - b).join(","),
    r.holes.map((h) => h.remove[0]).sort((a, b) => a - b).join(","), r.pockets.map((k) => k.floor).sort((a, b) => a - b).join(",")].join("|");
}
