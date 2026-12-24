// The whole mesh → editable part conversion, with intelligent defaults instead of settings:
//   recognise faces → find fillets, chamfers, holes, threads → take them out of the mesh → rebuild the solid →
//   put them back as DadCAD steps and check, with DadCAD's own engine, that the result matches the mesh.
// Anything that doesn't go back on cleanly stays part of the solid, so the result always matches.
import { holePositions } from "../core/holepattern";
import { Engine, importsHeld } from "../kernel/engine";
import { newDoc, type Feature, type ImportFeature } from "../core/types";
import type { Units } from "../core/expr";
import { build, forgetPatches, stitchTol } from "./brep";
import { type Prepared, describeRegions, prepareJoined } from "./convert";
import { defeature, recognise, type Excluded, type Recognised } from "./features";
import { Topo, volume as meshVolumeOf } from "./mesh";
import { regionAdjacency, sagVolume, triLabels } from "./segment";
import { toSteps, type StepInfo } from "./timeline";
import { threadVolumeDelta } from "./threads";
import { mark } from "./prof";
import { Nearest } from "./deviation";
import { facetSlack, measure } from "./measure";
import * as fit from "./fit";
import { turnedAxis, turnedProfile, turnedTree } from "./turned";
import { TripleMap, type V3, add, dot, scale, sub, unit } from "./la";
import { type Tree, defineTree, mixedTrees, rebuildTree } from "./rebuild";
import { type Square, squareUp } from "./square";
import { K, within, type Edge, type Shape } from "../kernel/geom";
import { stepBytes } from "../kernel/geom/wasmlib";
import { hasty } from "../kernel/geom/patience";
import { careful } from "../kernel/blend";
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
  tree?: { kind: "extrude" | "layers" | "revolve"; sketches: number; cuts?: number; chamfers?: number; /** of them, fully defined (constraints and dimensions) */ defined?: number;
    /** pieces brought in as rebuilt solids and joined on (part of a tree beats none) */ pieces?: number };
  /** the tolerance it was rebuilt to (mm), and the one it would pick for itself */
  tol: number; autoTol: number;
  /** it's tilted: the turn that stands it square (pass it back as the `square` option), and how far that is */
  square?: Square;
  /** for the review: the mesh (welded), what each triangle came back as, and the mesh's corners the part misses */
  view?: MeshView;
}
/** each triangle's part in the result: a face of the solid, a step (fillet, chamfer, hole, pocket, thread), or facets */
export const enum Role { Face = 0, Step = 1, Facet = 2 }
/** `off`: mesh corners where the part misses the mesh (or stands for a spot where it strays from it), `offDist` how far
 *  each; `part`: the built part's own triangles */
export interface MeshView { V: Float32Array; F: Uint32Array; role: Uint8Array; off: Uint32Array; offDist: Float32Array; part?: { V: Float32Array; F: Uint32Array }; step?: Int16Array }
export type ConvertResult =
  /** `step`: the rebuilt solid as a STEP file. `tree`: the steps that make it (sketches, extrusions…), used instead
   *  of importing it when given */
  /** `stepKeys[i]`: what leaves `steps[i]` in the solid when passed back in `exclude` (null: it can't be left in) */
  /** `stepLight[i]`: the step whose faces light up for step i (itself, or the step it goes with: a hole's chamfer) */
  | { kind: "solid"; step: Uint8Array; steps: Feature[]; tree?: Feature[]; report: ConvertReport; stepKeys?: (StepKey | null)[]; stepLight?: number[];
      /** the tolerance the solid's faces were stitched to: the import step reads its STEP back at it */ stepTol?: number }
  | { kind: "mesh"; reason: string; report: ConvertReport };

/** the features (by their regions) a step was made from: passed back in `exclude`, they stay part of the solid */
export interface StepKey { blends?: number[]; holes?: number[]; threads?: number[]; pockets?: number[] }
export interface ConvertOptions {
  units: Units;
  /** false: a plain solid, no steps */
  features?: boolean;
  /** how closely faces must follow the mesh (mm; its own pick by default) */
  tolerance?: number;
  /** steps to leave in the solid (the review's switches) */
  exclude?: StepKey;
  /** turn the mesh first (3×3 row-major): Stand it square, from the report's `square` */
  square?: number[];
  /** Make this a step: just the round, hole or pocket at this point (on the mesh) — everything else stays part of the
   *  solid, which stays a solid (no sketches) */
  only?: [number, number, number];
  /** the plain solid is being worked out elsewhere (another worker, side by side): don't build and check it first here */
  plainElsewhere?: boolean;
}
/** what the conversion tells as it goes, besides its progress */
export interface ConvertEvents {
  /** the plain solid, checked against the mesh, while the steps are still being worked out: something to bring in now */
  onSolid?(r: ConvertResult): void;
  /** steps as they check out (after each build and check) */
  onSteps?(steps: { type: string; name: string }[]): void;
  /** the regions found to be rounds, holes, pockets and threads — steps to be, before any is checked */
  onFound?(regions: number[]): void;
}

export type Progress = (stage: string, f: number) => void;

export async function meshToSolid(bytes: Uint8Array, name: string, opts: ConvertOptions, progress?: Progress, ev: ConvertEvents = {}): Promise<ConvertResult> {
  forgetPatches();
  return convertPrepared(await prepareJoined(bytes, name, progress, opts.tolerance, opts.square), name, opts, progress, ev);
}

/** a mesh already read and taken apart into faces (see convert.ts: a session keeps it for the next choice) as a part */
export async function convertPrepared(p: Prepared, name: string, opts: ConvertOptions, progress?: Progress, ev: ConvertEvents = {}): Promise<ConvertResult> {
  // (nothing it makes in the kernel outlives it: the answer is a STEP file and steps)
  refused.clear();
  careful.look = false;
  return within(() => converted(p, name, opts, progress, ev), () => importsHeld()).finally(() => { careful.look = true; });
}
async function converted(p: Prepared, name: string, opts: ConvertOptions, progress?: Progress, ev: ConvertEvents = {}): Promise<ConvertResult> {
  const T0 = Date.now();
  const L = (globalThis as any).DBG || (globalThis as any).PIPEDBG ? (m: string) => console.log(`[m2s] ${m} at ${Date.now() - T0}ms`) : () => {};
  L(`prepared: ${p.topo.nf} tris, ${p.regions.length} regions`);
  const warnings: string[] = [];
  if (p.joined) warnings.push(`The file had ${p.joined} shapes stacked together but never joined: they were joined into one first`);
  if (p.gapsFilled) warnings.push(`Closed ${p.gapsFilled} small gap${p.gapsFilled > 1 ? "s" : ""} in the mesh`);
  if (p.skipped) warnings.push(`${p.skipped === 1 ? "One triangle" : `${p.skipped.toLocaleString("en")} triangles`} in the file had a corner that isn't a number, and ${p.skipped === 1 ? "was" : "were"} left out`);
  if (p.trued) warnings.push(`It sat a hair off square (${p.trued < 0.01 ? p.trued.toFixed(3) : p.trued.toFixed(2)}°): set square first`);
  if (p.thinnedFrom) warnings.push(`It was thinned from ${p.thinnedFrom.toLocaleString("en")} triangles to ${p.topo.nf.toLocaleString("en")} first`);
  // (tilted? the turn that stands it square, offered in the review)
  const square = squareUp(p);
  const report = (faces: number, steps: Feature[], kept: number): ConvertReport => ({
    triangles: p.topo.nf, faces, recognised: p.recognised, kinds: describeRegions(p.regions),
    steps: {
      fillets: steps.filter((s) => s.type === "fillet").reduce((n, s: any) => n + s.edges.length, 0),
      chamfers: steps.filter((s) => s.type === "chamfer").reduce((n, s: any) => n + s.edges.length, 0),
      holes: steps.filter((s) => s.type === "hole").reduce((n, s: any) => n + holePositions(s, Number).length, 0),
      threads: steps.filter((s) => s.type === "thread").length,
      pockets: steps.filter((s) => s.type === "extrude").length,
    },
    kept, gapsFilled: p.gapsFilled, warnings, tol: p.tol, autoTol: p.autoTol, ...(square ? { square } : {}),
  });
  /** the review's picture: each triangle's part, from what was taken out as steps and what came back as facets */
  const view = (rec: Recognised | null, facets: Iterable<number>, check: { off: number[]; offDist?: Map<number, number>; strays?: [number, number][]; part?: { V: Float32Array; F: Uint32Array } } | null, stepOfRegion?: Map<number, number>): MeshView => {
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
    // (the corners off the mesh, and those standing for where the part strays from it, with how far)
    const offMap = new Map<number, number>();
    for (const v of check?.off ?? []) offMap.set(v, check?.offDist?.get(v) ?? 0);
    for (const [v, d] of check?.strays ?? []) offMap.set(v, Math.max(offMap.get(v) ?? 0, d));
    // (which step each triangle went to, for the review's "tap a step, see its faces")
    let stepIdx: Int16Array | undefined;
    if (stepOfRegion?.size) { stepIdx = new Int16Array(p.topo.nf).fill(-1); for (let t = 0; t < p.topo.nf; t++) stepIdx[t] = stepOfRegion.get(Lb[t]) ?? -1; }
    return { V: Float32Array.from(p.topo.V), F: Uint32Array.from(p.topo.F), role, off: Uint32Array.from(offMap.keys()), offDist: Float32Array.from(offMap.values()), part: check?.part, step: stepIdx };
  };
  // a turned part (the same all the way round one axis, threads aside): its profile spun round the axis, straight from
  // the mesh, the threads put back as steps — when it matches the mesh
  // (Make this a step works on a solid of true faces: freeform ones it would have to rebuild from the mesh)
  if (opts.only && p.recognised < 0.995) return { kind: "mesh", reason: "freeform", report: report(0, [], 0) };
  if (opts.features !== false && !opts.only && !(globalThis as any).M2S_NOTURN) {
    const t = await turnedPart(p, recognise(p.topo, p.regions, p.tol), opts.units, L);
    mark("turned");
    if (t) {
      const rep = report(t.faces, t.steps, 0);
      rep.tree = { kind: "revolve", sketches: 1, defined: t.defined };
      // (every bit of it is the sketch's, curves included; the threads are steps)
      // (a turned part's threads are cut into its revolved profile: there's no solid for them to stay part of)
      const keys = t.steps.map(() => null);
      rep.view = view(null, [], { off: t.off, offDist: t.offDist, part: t.part }, new Map(t.steps.flatMap((s: any, i) => (s.threadRid >= 0 ? [[s.threadRid, i] as [number, number]] : []))));
      for (let k = 0; k < rep.view.role.length; k++) rep.view.role[k] = t.threadTris.has(k) ? Role.Step : Role.Face;
      // (a thread found in the profile rather than by the thread finder has no region: its band is its step's)
      const bandStep = t.steps.findIndex((s: any) => s.threadRid < 0);
      if (bandStep >= 0 && rep.view.step) for (let k = 0; k < rep.view.role.length; k++) if (t.threadTris.has(k) && rep.view.step[k] < 0) rep.view.step[k] = bandStep;
      for (const s of t.steps) delete (s as any).threadRid;
      return { kind: "solid", step: t.step, steps: t.steps, tree: t.tree, report: rep, stepKeys: keys };
    }
  }
  // a sculpture or a scan: almost nothing in it is a plane or a cylinder. Its freeform areas come back as a few
  // smooth patches when they can (a solid you can cut, drill and add to); a solid of thousands of facets helps nobody,
  // so if the patches don't take, it stays a mesh. Nobody waits for the patches in the app — the mesh can be brought in
  // at once and the solid swapped in when it's ready — so there they're tried on meshes twice the size
  let loose = 0; for (const r of p.regions) if (!r.model) loose += r.tris.length;
  if (p.recognised < 0.4 || loose > 12000) {
    const reason = p.recognised < 0.4 ? "organic" : "detailed";
    if (p.topo.nf > (ev.onSolid ? 60000 : 30000)) return { kind: "mesh", reason, report: { ...report(0, [], 0), view: view(null, p.regions.map((r) => r.id), null) } };
    progress?.("Fitting smooth surfaces", 0.6);
    const b = buildBase(p, { blends: [], corners: [], holes: [], threads: [], pockets: [] }, 4000, ev.onSolid ? 240_000 : 120_000, undefined, undefined, (f) => progress?.("Fitting smooth surfaces, region by region", 0.6 + 0.35 * f));
    if (!b || b.faces > 800) return { kind: "mesh", reason, report: { ...report(0, [], 0), view: view(null, p.regions.map((r) => r.id), null) } };
    warnings.push("The freeform areas came back as smooth surfaces, close to the mesh but not exact");
    return { kind: "solid", step: stepOf(b), stepTol: b.stitch, steps: [], report: { ...report(b.faces, [], 0), view: view(null, b.discarded, null) } };
  }

  const none: Recognised = { blends: [], corners: [], holes: [], threads: [], pockets: [] };
  let kindTry = 0, kindAll: Recognised | null = null, kindSaid = "";
  // (which kind stayed in the solid, said once: replaced as the tries go on)
  const kindNote = (m: string | null) => { const i = warnings.indexOf(kindSaid); if (kindSaid && i >= 0) warnings.splice(i, 1); kindSaid = m ?? ""; if (m) warnings.push(m); };
  // (steps the review asked to leave in the solid start out excluded)
  const asked = opts.exclude ?? {};
  const exclude: Excluded & { pockets: Set<number> } = { blends: new Set<number>(asked.blends), holes: new Set<number>(asked.holes), threads: new Set<number>(asked.threads), pockets: new Set<number>(asked.pockets) };
  // (for tests: blends to leave in the solid the first time round, as if they wouldn't go back on with the rest there)
  const keepFirst = (globalThis as any).M2S_KEEP_FIRST as ((b: { kind: string; size: number }) => boolean) | undefined;
  const find = (): Recognised => {
    if (opts.features === false) return none;
    const r = recognise(p.topo, p.regions, p.tol, exclude);
    if (!keepFirst) return r;
    for (const b of r.blends) if (keepFirst(b)) exclude.blends.add(b.rid);
    return { ...r, blends: r.blends.filter((b) => !keepFirst(b)) };
  };
  let adjMemo: ReturnType<typeof regionAdjacency> | null = null;
  const adj = () => (adjMemo ??= regionAdjacency(p.topo, triLabels(p.topo, p.regions)));
  mark("misc");
  let rec = find();
  mark("recognise");
  // Make this a step: the round (with the rounds it runs on into, the same size), hole, pocket or thread under the
  // point; the rest stay part of the solid
  if (opts.only) {
    const target = onlyAt(p, rec, opts.only, adj);
    L(`only: ${target ? `${target.blends.size} blends${target.hole ? ", a hole" : ""}${target.pocket ? ", a pocket" : ""}${target.thread ? ", a thread" : ""}` : "nothing there"} (found ${rec.blends.length} blends, ${rec.holes.length} holes, ${rec.pockets.length} pockets)`);
    if (!target) return { kind: "mesh", reason: "nothing", report: report(0, [], 0) };
    // (until nothing else is found: a countersink left in the solid can be found next time as a chamfer)
    for (let k = 0; k < 4; k++) {
      let more = 0;
      for (const b of rec.blends) if (!target.blends.has(b.rid)) { exclude.blends.add(b.rid); more++; }
      for (const h of rec.holes) if (h.remove[0] !== target.hole?.remove[0]) { exclude.holes.add(h.remove[0]); more++; }
      for (const pk of rec.pockets) if (pk.floor !== target.pocket?.floor) { exclude.pockets.add(pk.floor); more++; }
      for (const t of rec.threads) if (t.rid !== target.thread?.rid) { exclude.threads.add(t.rid); more++; }
      if (!more) break;
      rec = find();
    }
  }
  const found = rec.blends.length + rec.holes.length + rec.pockets.length;
  ev.onFound?.([...rec.blends.map((b) => b.rid), ...rec.corners, ...rec.holes.flatMap((h) => h.remove), ...rec.pockets.flatMap((k) => k.remove), ...rec.threads.map((t) => t.rid)]);
  progress?.("Building the solid", 0.72);
  L(`recognised: ${rec.blends.length} blends, ${rec.holes.length} holes, ${rec.threads.length} threads`);
  if ((globalThis as any).PIPEDBG) for (const b of rec.blends) L(`  blend ${b.rid} ${b.kind} ${b.size.toFixed(2)} supports ${b.supports.join(",")} (${b.supports.map((x) => p.regions.find((r) => r.id === x)?.model?.type).join(",")})`);
  let plainVolume: number | undefined;
  // (how finely built parts are meshed to be measured; and how many build-and-checks it's had — how hard it tries is
  // counted in checks, not seconds, so a phone gets the same part as a desktop, only later)
  const mt = meshTolFor(p.tol);
  let checks = 0;
  const solo = new Set<number>(), early = new Set<number>();
  const knownBad = new Set<number>();
  const hasThreads = p.regions.some((r) => r.model?.type === "thread");
  let lastSig = "", lastBase: Base | null = null;
  let surfaceMemo: SurfaceCheck | null = null;
  const surface = (): SurfaceCheck => {
    if (surfaceMemo) return surfaceMemo;
    const skip = new Set<number>();
    for (const r of p.regions) if (r.model?.type === "thread") for (const v of p.topo.verts(r.tris)) skip.add(v);
    let nearMemo: Nearest | null = null;
    return (surfaceMemo = {
      topo: p.topo, skip, tol: p.tol, limit: Math.max(0.05, 6 * p.tol),
      labels: triLabels(p.topo, p.regions), models: new Map(p.regions.map((r) => [r.id, r.model])), near: () => (nearMemo ??= new Nearest({ V: p.topo.V, F: p.topo.F })),
    });
  };
  /** the result from a checked round: the steps on their solid, and the sketches that make it if they can be found */
  async function finish(base: Base, steps: StepInfo[], check: CheckResult, rec: Recognised): Promise<ConvertResult> {
      let feats = steps.map((s) => s.feature);
      // (each step's regions — what the review lights up for it — and what leaves it in the solid)
      const keyOf = (s: StepInfo, r: Recognised): StepKey => ({ blends: [...s.blends], holes: s.holes.map((i) => r.holes[i].remove[0]), threads: [...s.threads], pockets: [...(s.pockets ?? [])] });
      const regionsOf = (s: StepInfo, r: Recognised): number[] => {
        const out = [...s.blends, ...s.threads];
        for (const i of s.holes) out.push(...r.holes[i].remove);
        for (const f of s.pockets ?? []) out.push(...(r.pockets.find((k) => k.floor === f)?.remove ?? []));
        // (a corner where rounds meet goes with them)
        const A = adj();
        for (const k of r.corners) if ([...(A.get(k)?.keys() ?? [])].some((n) => s.blends.includes(n))) out.push(k);
        return out;
      };
      let infos: { info: StepInfo; rec: Recognised }[] = steps.map((info) => ({ info, rec }));
      let kept = found - rec.blends.length - rec.holes.length - rec.pockets.length;
      progress?.("Working out how it was drawn", 0.97);
      let tree = opts.only ? null : await treeFor(base.shape, feats, opts.units, check.volume, p.tol, mt);
      mark("tree");
      L(`tree: ${tree ? tree.kind + ", " + tree.sketches + " sketches" : "none"}`);
      // fillets still in the solid (ones that weren't found, or wouldn't go back on, with the rest there) block the
      // sketches it was drawn from: take them off the rebuilt solid itself and put them back as steps of their own,
      // before the others — a fillet that rounds off another fillet's edge went on first when the part was drawn
      let cur = base, curP = p, curVolume = check.volume;
      // (not on a big solid: each level is a whole build and two checks, tens of seconds on a few hundred faces, and on
      // one that big what's left in it is rarely all that keeps the sketches out)
      // (and where the sketches came with a lump beside them that isn't one: most often it's those fillets that make it so)
      for (let level = 0; (!tree || (tree.pieces && kept > 0)) && opts.features !== false && !opts.only && level < 3 && checks < STRIP_CHECKS && cur.faces <= STRIP_FACES; level++) {
        const s = await stripLeftovers(curP, cur, feats, curVolume, exclude, opts.units, name, L, knownBad, surface(), mt, asked.blends);
        checks += 2;
        mark("strip");
        if (!s || (tree && !s.tree)) break;
        L(`level ${level + 2}: ${s.rec.blends.length} more blends off, ${s.base.faces} faces, tree ${s.tree ? s.tree.kind : "none"}`);
        kept = Math.max(0, kept - s.rec.blends.filter((b) => exclude.blends.has(b.rid)).length);
        s.rec.blends.forEach((b) => exclude.blends.delete(b.rid));
        feats = [...s.steps, ...feats];
        infos = [...s.infos.map((info) => ({ info, rec: s.rec })), ...infos];
        cur = s.base; curP = s.p; curVolume = s.volume; tree = s.tree;
      }
      // (a round that has nothing left to do on the sketches goes with the one that ran on along its edge)
      if (tree?.idle?.size) {
        const done = tree.idle, size = (f: any) => `${f.type} ${f.radius ?? f.distance ?? ""}`;
        infos.forEach(({ info, rec: r }, i) => {
          if (!done.has(info.feature.id)) return;
          const by = [...infos.keys()].filter((j) => infos[j].rec === r && !done.has(infos[j].info.feature.id) && size(infos[j].info.feature) === size(info.feature)).sort((a, b) => Math.abs(a - i) - Math.abs(b - i))[0];
          if (by !== undefined) infos[by] = { info: { ...infos[by].info, blends: [...infos[by].info.blends, ...info.blends] }, rec: r };
        });
        infos = infos.filter(({ info }) => !done.has(info.feature.id)); feats = feats.filter((f) => !done.has(f.id));
      }
      const rep = report(cur.faces, feats, kept);
      const stepOfRegion = new Map<number, number>();
      // (a pocket's sketch goes with its cut: the cut is the step the review lights up)
      infos.forEach(({ info, rec: r }, i) => { if (info.feature.type === "sketch") return; for (const x of regionsOf(info, r)) if (!stepOfRegion.has(x)) stepOfRegion.set(x, i); });
      rep.view = view(rec, [...knownBad, ...base.discarded], check, stepOfRegion);
      if (tree) { rep.tree = { kind: tree.kind, sketches: tree.sketches, cuts: tree.cuts, chamfers: tree.chamfers, defined: (tree as any).defined ?? 0, ...(tree.pieces ? { pieces: tree.pieces } : {}) }; rep.steps.chamfers += tree.chamfers ?? 0; }
      // (a step made as part of another — the chamfer on a hole's far edge goes with the hole — can't be left in the
      // solid on its own, and lights up with the step it goes with)
      const keys: (StepKey | null)[] = infos.map(({ info, rec: r }) => keyOf(info, r));
      const json = keys.map((k) => JSON.stringify(k));
      const light = keys.map((_, i) => json.indexOf(json[i]));
      light.forEach((j, i) => { if (j !== i) keys[i] = null; });
      return { kind: "solid", step: stepOf(cur), stepTol: cur.stitch, steps: feats, ...(tree ? { tree: tree.features } : {}), report: rep, stepKeys: keys, stepLight: light };
    }
  // the plain solid first, checked against the mesh (one build and check): something to bring in now while the steps
  // are worked out. What's off on it is off on the steps' solid too — a kept face that has to be rebuilt from its
  // facets here, with nothing taken out beside it, would have to be there as well — so that carries over, and the
  // steps' first round doesn't find it out again: the plain solid costs about what it saves
  if (opts.features !== false && ev.onSolid && !opts.plainElsewhere && (rec.blends.length || rec.holes.length || rec.pockets.length)) {
    progress?.("Building the solid", 0.72);
    const removed = new Set<number>([...rec.blends.map((b) => b.rid), ...rec.corners, ...rec.holes.flatMap((h) => h.remove), ...rec.pockets.flatMap((k) => k.remove)]);
    const besideRemoved = (r: number) => removed.has(r) || [...(adj().get(r)?.keys() ?? [])].some((n) => removed.has(n));
    const b = buildBase(p, none, undefined, undefined, knownBad);
    if (b) {
      // (a thread is built at its crest in the plain solid: it's measured against itself there, and by its surface —
      // and that's the volume the steps have to give back, as the solid in hand, not as read back)
      if (hasThreads) plainVolume = measure(b.shape, mt).volume;
      const c = await validate(b, [], opts.units, name, hasThreads ? plainVolume! : p.meshVolume, mt, surface());
      checks++;
      if (c.volumeOk) {
        const rep = report(b.faces, [], found);
        rep.view = view(null, b.discarded, c);
        if (c.off.length) rep.warnings = [...rep.warnings, "The rounds and holes are worked out next: this is the plain solid meanwhile"];
        ev.onSolid({ kind: "solid", step: stepOf(b), stepTol: b.stitch, steps: [], report: rep });
        L(`plain solid: ${b.faces} faces, ${c.off.length} corners off`);
        const fix = c.off.length >= 2 || c.offRegions.size ? offCauses(p, none, c.off, adj(), c.offRegions) : null;
        for (const r of [...b.discarded, ...(fix?.regions ?? [])]) if (!besideRemoved(r)) knownBad.add(r);
      }
    }
  }
  // (the last round that checked out, before a face was made facets to bring the part onto the mesh: if that
  // doesn't build, this is the result — a fix to the surface never makes it worse)
  let good: { base: Base; steps: StepInfo[]; check: CheckResult; rec: Recognised } | null = null;
  // (a solid that won't read back from its STEP; the plain solid already built and checked when the rounds ran out)
  let unreadable: string | undefined;
  let plainTried: { base: Base; check: CheckResult } | null = null;
  // (how far off the last round that had faces put right was: see "stuck" below)
  let fixedOff: number | null = null;
  for (let round = 0; round < 8; round++) {
    // (Make this a step tries the one feature, and gives up rather than going round again on a big part)
    if (opts.only && (checks >= 2 || !(rec.blends.length || rec.holes.length || rec.pockets.length || rec.threads.length))) break;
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
      // a point let into a corner past a folded facet may have gone to the wrong corner: every fold counts, once
      if (culprits.size && !exclude.strictFolds) { L("gaps: every fold counts"); exclude.strictFolds = true; rec = find(); continue; }
      // blends that left gaps when taken out: try again without them
      if (culprits.size && culprits.size < rec.blends.length) { L(`blends ${[...culprits].join(",")} left gaps: leaving them in`); culprits.forEach((b) => exclude.blends.add(b)); rec = find(); continue; }
      rec = { ...none, threads: [...(kindAll ?? rec).threads.filter((t) => !tapsOf(kindAll ?? rec).includes(t)), ...tapsOf(kindAll ?? rec)] };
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
    const steps = toSteps(BODY, rec, opts.units, p.tol, solo, early);
    progress?.("Checking the steps", Math.min(0.97, 0.85 + round * 0.03));
    // threads come back as their crest cylinder in the quick check: the solid then holds that much more
    let expected = p.meshVolume;
    if (hasThreads) {
      // the solid with every face as found (its thread too, as its crest) is what the steps have to give back; an
      // estimate of the crest's volume from the facets when that can't be built
      if (plainVolume == null) { const b = buildBase(p, { ...none, threads: [] }); plainVolume = b ? measure(b.shape, mt).volume : NaN; }
      if (Number.isFinite(plainVolume)) expected = plainVolume;
      else for (const th of rec.threads) { const r = p.regions.find((x) => x.id === th.rid); if (r && r.model?.type === "thread") expected += threadVolumeDelta(p.topo, r.tris, r.model); }
    }
    mark("steps");
    const check = await validate(base, steps.map((s) => s.feature), opts.units, name, expected, mt, { ...surface(), loose: cornerSlack(p, rec), volSlack: tapSlack(rec) });
    if (check.idle?.size) steps.splice(0, steps.length, ...steps.filter((s) => !check.idle!.has(s.feature.id)));
    checks++;
    mark("validate");
    // the solid itself doesn't read back from its STEP: no step is to blame. The last round that checked out, else the
    // plain solid (with nothing taken out, its faces are as found), else — failing that too — the mesh
    if (check.unreadable) {
      L(`the solid didn't read back (${check.unreadable})`);
      if (good) return finish(good.base, good.steps, good.check, good.rec);
      if (!rec.blends.length && !rec.holes.length && !rec.pockets.length && !rec.threads.length) { unreadable = check.unreadable; break; }
      rec = none; lastSig = "";
      continue;
    }
    ev.onSteps?.(steps.filter((s) => !check.failed.has(s.feature.id)).map((s) => ({ type: s.feature.type, name: s.feature.name })));
    // a fix that brought the part back onto the mesh, and left a round that won't go on now: that one stays in the solid too, and once more round. (The
    // round before was kept instead until v0.28: 13 corners a quarter of a millimetre off, for the sake of one 1 mm round)
    if (good && check.failed.size && check.volumeOk && checks < SURFACE_CHECKS && offCount(check) < offCount(good.check) && steps.every((s) => !check.failed.has(s.feature.id) || (s.blends.length && !s.holes.length && !s.threads.length && !(s.pockets ?? []).length))) {
      for (const s of steps) if (check.failed.has(s.feature.id)) s.blends.forEach((b) => exclude.blends.add(b));
      L(`${check.failed.size} rounds won't go on after the fix: they stay in the solid`); rec = find(); continue;
    }
    if (good && (check.failed.size || !check.volumeOk)) { L("steps failed after making faces facets: keeping the last round"); return finish(good.base, good.steps, good.check, good.rec); }
    L(`validated: ${check.failed.size} failed, volume ${check.volumeOk ? "ok" : "off"}, ${check.off.length} corners off the surface, ${check.offRegions.size} faces astray; steps ${steps.map((s) => s.feature.name).join(", ")}`);
    if ((globalThis as any).PIPEDBG && check.off.length) {
      const L2 = triLabels(p.topo, p.regions), cnt = new Map<number, number>();
      const offV = new Set(check.off);
      const worst = new Map<number, number>();
      for (let t = 0; t < p.topo.nf; t++) for (let k = 0; k < 3; k++) if (offV.has(p.topo.F[3 * t + k])) { cnt.set(L2[t], (cnt.get(L2[t]) ?? 0) + 1); worst.set(L2[t], Math.max(worst.get(L2[t]) ?? 0, check.offDist.get(p.topo.F[3 * t + k]) ?? 0)); }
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
      if (blendOnly && lost <= 0.001 * p.meshVolume && (tried || checks >= SOLO_CHECKS)) {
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
      if (split && checks < SPLIT_CHECKS) { L(`${split} steps failed: trying their edges one by one`); continue; }
      // a round that fails where it comes in the order often goes on before the rounds it meets (the kernel's fillets
      // depend on what's been rounded already): one more check, the same solid, with those first
      let moved = 0;
      for (const s of steps) if (check.failed.has(s.feature.id) && s.blends.length && !s.holes.length && s.blends.some((b) => !early.has(b))) { s.blends.forEach((b) => early.add(b)); moved++; }
      if (moved && checks < SPLIT_CHECKS + 1) { L(`${moved} rounds failed: trying them first`); continue; }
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
    // off the mesh's surface somewhere (the volume can hold while a corner is wrong both ways — and when it doesn't,
    // the surface says where): a feature taken out there, or beside a kept face that's off, stays in the solid; a kept
    // face that's off with nothing taken out beside it is rebuilt from the mesh's own facets, there and nowhere else —
    // the part never comes back worse than the mesh it came from
    // (a fix that left it no nearer the mesh than the round before won't get there by going round again: each round is a
    // whole build and check — 14 s a time on a damaged Tinkercad car the fuzzing made, six times over)
    const stuck = !check.volumeOk && fixedOff !== null && offCount(check) >= fixedOff;
    if (stuck) L(`the surface fixes aren't getting nearer (${offCount(check)} off, ${fixedOff} before)`);
    if ((check.off.length >= 2 || check.offRegions.size) && round < 7 && checks < SURFACE_CHECKS && !stuck) {
      const fix = offCauses(p, rec, check.off, adj(), check.offRegions);
      fixedOff = offCount(check);
      if (fix.blends.size || fix.holes.size || fix.pockets.size || fix.regions.size) {
        L(`${check.off.length} points off the mesh, ${check.offRegions.size} faces astray: leaving ${fix.blends.size + fix.holes.size + fix.pockets.size} features in, ${fix.regions.size} faces as facets`);
        fix.blends.forEach((b) => exclude.blends.add(b));
        fix.holes.forEach((h) => exclude.holes.add(h));
        fix.pockets.forEach((k) => exclude.pockets.add(k));
        fix.regions.forEach((r) => knownBad.add(r));
        if (fix.regions.size) lastSig = "";
        // (fewer points off than this round, or it's not kept: a round that checks out but sits a little off the mesh
        // beats none)
        if (check.volumeOk && (!good || offCount(check) < offCount(good.check))) good = { base, steps, check, rec };
        rec = find();
        continue;
      }
    }
    // the volume off with every step in, and nothing on the surface to say where: one kind of step at a time before
    // giving them all up — the holes and pockets without the rounds and chamfers, then the other way round (a chamfer
    // that went the wrong way took the two good holes with it on the trimesh angle block until v0.27)
    if (!check.volumeOk && (kindTry === 0 ? rec.blends.length && (rec.holes.length || rec.pockets.length) : kindTry === 1 && kindAll)) {
      if (kindTry === 0) { kindTry = 1; kindAll = rec; rec = { ...rec, blends: [], corners: [] }; kindNote("Its rounded and bevelled edges stay part of the solid: put back as steps they changed the shape"); L("volume off, nothing to place it by: the holes and pockets alone"); continue; }
      kindNote("Its holes and pockets stay part of the solid: put back as steps they changed the shape");
      kindTry = 2; rec = { ...kindAll!, holes: [], pockets: [], threads: [...kindAll!.threads, ...tapsOf(kindAll!)] }; L("…still off: the rounds and chamfers alone"); continue;
    }
    if (!check.volumeOk && (rec.blends.length || rec.holes.length || rec.pockets.length)) {
      kindNote(null);
      warnings.push("Couldn't make the fillets, chamfers and holes editable without changing the shape, so they're part of the solid");
      rec = { ...none, threads: rec.threads };
      continue;
    }
    // edges tried one by one to find the one that wouldn't go: the rest go back together, a step per size as they'd
    // have been (one more check; kept only if it holds as well)
    if (solo.size && checks < SURFACE_CHECKS) {
      const merged = toSteps(BODY, rec, opts.units, p.tol, undefined, early);
      if (merged.length < steps.length) {
        const c2 = await validate(base, merged.map((s) => s.feature), opts.units, name, expected, mt, { ...surface(), loose: cornerSlack(p, rec), volSlack: tapSlack(rec) });
        checks++;
        L(`edges one by one put back together: ${c2.failed.size} failed, volume ${c2.volumeOk ? "ok" : "off"}, ${offCount(c2)} off (was ${offCount(check)})`);
        if (!c2.failed.size && c2.volumeOk && offCount(c2) <= offCount(check)) return finish(base, merged.filter((s) => !c2.idle?.has(s.feature.id)), c2, rec);
      }
    }
    // (nothing left to take out and the volume still off: no answer here — the last resort checks it on its own terms)
    // (pieces that overlapped, fused in the B-rep, have no volume of the mesh's to match: their surface was checked)
    if (!check.volumeOk && !base.fused) { L(`volume ${check.volume} vs ${expected} with nothing left to take out`); if (!steps.length) plainTried = { base, check }; break; }
    return finish(base, steps, check, rec);
  }
  if (good) return finish(good.base, good.steps, good.check, good.rec);
  if (opts.only) return { kind: "mesh", reason: "failed", report: report(0, [], found) };
  // last resort: the plain rebuilt solid — checked like any other: a solid that isn't this part (nothing in it, it won't
  // read back from its STEP, or more than a percent off the mesh's volume) is no answer, and the mesh comes in instead: that's a
  // solid too, and exact; half a percent off is said
  const failedMesh = (): ConvertResult => ({ kind: "mesh", reason: "failed", report: { ...report(0, [], found), view: view(null, p.regions.map((r) => r.id), null) } });
  if (unreadable) { L(`last resort: it won't read back (${unreadable}): it stays a mesh`); return failedMesh(); }
  // (the plain solid just built and checked, when that's what the last round was)
  const plain = plainTried?.base ?? buildBase(p, { blends: [], corners: [], holes: [], threads: [], pockets: [] });
  if (!plain) return failedMesh();
  const last = plainTried?.check ?? await validate(plain, [], opts.units, name, p.meshVolume, mt, surface());
  if (!plainTried) checks++;
  if (last.unreadable) { L(`last resort: it won't read back (${last.unreadable}): it stays a mesh`); plain.shape.delete(); return failedMesh(); }
  const astray = (last.volume - p.meshVolume) / p.meshVolume;
  if (!(last.volume > 0) || (!hasThreads && Math.abs(astray) > 0.01)) { L(`last resort: volume ${last.volume} vs ${p.meshVolume}: it stays a mesh`); plain.shape.delete(); return failedMesh(); }
  if (!hasThreads && Math.abs(astray) > 0.005) warnings.push(`It came out ${(100 * Math.abs(astray)).toFixed(1)}% ${astray > 0 ? "bigger" : "smaller"} than the mesh: look it over before you print it, or bring it in as a mesh`);
  const tree = opts.only ? null : await treeFor(plain.shape, [], opts.units, NaN, p.tol, mt);
  const rep = report(plain.faces, [], found);
  rep.view = view(null, plain.discarded, last);
  if (tree) { rep.tree = { kind: tree.kind, sketches: tree.sketches, cuts: tree.cuts, chamfers: tree.chamfers, defined: (tree as any).defined ?? 0, ...(tree.pieces ? { pieces: tree.pieces } : {}) }; rep.steps.chamfers += tree.chamfers ?? 0; }
  return { kind: "solid", step: stepOf(plain), stepTol: plain.stitch, steps: [], ...(tree ? { tree: tree.features } : {}), report: rep };
}

/**
 * What's under a point on the mesh, for Make this a step: a hole, pocket or thread, or a round — with the rounds of the
 * same kind and size it runs on into smoothly (a round along an edge is one round however many faces it took), and
 * with the rounds round a corner scrap tapped. Null when the point isn't on the mesh or nothing found is there.
 */
function onlyAt(p: Prepared, rec: Recognised, at: [number, number, number], adj: () => ReturnType<typeof regionAdjacency>):
  { blends: Set<number>; hole?: Recognised["holes"][number]; pocket?: Recognised["pockets"][number]; thread?: Recognised["threads"][number] } | null {
  const hit = new Nearest({ V: p.topo.V, F: p.topo.F }).nearest(at, Math.max(0.05, 10 * p.tol));
  if (!hit || hit.t < 0 || !(hit.d <= Math.max(0.05, 10 * p.tol))) return null;
  const rid = triLabels(p.topo, p.regions)[hit.t];
  const hole = rec.holes.find((h) => h.remove.includes(rid));
  if (hole) return { blends: new Set(), hole };
  const pocket = rec.pockets.find((k) => k.remove.includes(rid));
  if (pocket) return { blends: new Set(), pocket };
  const thread = rec.threads.find((t) => t.rid === rid);
  if (thread) return { blends: new Set(), thread };
  const A = adj();
  const start = rec.blends.filter((b) => b.rid === rid || (rec.corners.includes(rid) && A.get(rid)?.has(b.rid)));
  if (!start.length) return null;
  // (the chain: same kind, same size, side by side)
  const blends = new Set(start.map((b) => b.rid));
  const queue = [...start];
  while (queue.length) {
    const b = queue.pop()!;
    for (const o of rec.blends) {
      if (blends.has(o.rid) || o.kind !== b.kind || Math.abs(o.size - b.size) > Math.max(2 * p.tol, 0.01 * b.size)) continue;
      const touching = A.get(b.rid)?.has(o.rid) || rec.corners.some((k) => A.get(k)?.has(b.rid) && A.get(k)?.has(o.rid));
      if (touching) { blends.add(o.rid); queue.push(o); }
    }
  }
  return { blends };
}

/**
 * The base as the steps that would have made it (see rebuild.ts), if they make exactly the same solid — checked with
 * DadCAD's own engine, alone and then with the fillets, holes and threads on top (`withSteps`: the volume those gave
 * on the imported solid).
 */
async function treeFor(shape: Shape, steps: Feature[], units: Units, withSteps: number, tol: number, mt: number): Promise<(Tree & { defined: number; /** steps that do nothing on it */ idle: Set<string> }) | null> {
  let idle = new Set<string>();
  const D = (globalThis as any).DBG || (globalThis as any).TREEDBG ? (...m: any[]) => console.log("  tree:", ...m) : () => {};
  try {
    const one = within(() => hasty(() => rebuildTree(shape, units, BODY, tol)));
    // (when the part doesn't all run one way: a main body and the pieces added to it or cut from it, best first)
    const candidates = one ? [one] : within(() => hasty(() => mixedTrees(shape, units, BODY, 3, stitchTol(tol), tol)));
    if (!candidates.length) { D("no decomposition"); return null; }
    // each with its sketches fully defined (constraints, round-number dimensions) when that still makes the same part;
    // else as drawn
    for (const tree of candidates) {
      for (const k of [1, 0.2]) {
        const d = defineTree(tree.features, units, tol * k);
        if (d.dimensions && await treeHolds({ ...tree, features: d.features }, true)) return { ...tree, features: d.features, defined: d.defined, idle };
        D(`defined sketches didn't hold${k === 1 ? "" : ", in finer numbers either: as drawn"}`);
      }
      if (await treeHolds(tree)) return { ...tree, defined: 0, idle };
    }
    return null;
    function treeHolds(tree: Tree, strict = false): Promise<boolean> { return within(() => holds(tree, strict), () => importsHeld()); }
    async function holds(tree: Tree, /** no more than half a percent off the solid (or half the tolerance all over) */ strict: boolean): Promise<boolean> {
      const eng = new Engine("preview"); eng.meshes = false;
      const doc = newDoc("tree", units);
      doc.features = tree.features;
      const r = await eng.evaluate(doc);
      const bad = r.status.filter((s) => s.error || s.warning);
      if (bad.length) { D("steps failed", bad.map((b) => `${b.id}: ${b.error ?? b.warning}`).join("; ")); return false; }
      const made = bodyShape(eng);
      if (!made) { D("no body"); return false; }
      // (both measured from their triangles, meshed alike: milliseconds, where the kernel takes seconds on a big part)
      const m0 = measure(shape, mt), v0 = m0.volume, v1 = measure(made, mt).volume;
      // the steps make the ideal shape; the imported solid's edges were fitted to the mesh, within its tolerance (a few
      // of them, where the faces were fitted to a coarsely cut mesh — SMLib's own exports — or the section came back
      // as a spline: the surface check below is what says it's the same part)
      const most = Math.max(1e-5 * v0, 2 * tol * m0.area, 1e-3) + facetSlack(m0.area, mt), tolV = strict ? Math.min(most, Math.max(5e-3 * v0, 0.5 * tol * m0.area)) : most;
      if (!(Math.abs(v1 - v0) <= tolV)) { D("volume", v1, "vs", v0); if ((globalThis as any).TREEDBG > 2) for (const f of tree.features as any[]) D("   ", f.type, f.name, f.op ?? "", f.type === "sketch" ? JSON.stringify(f.plane).slice(0, 160) : f.type === "extrude" ? `dist ${f.distance} flip ${!!f.flip} targets ${JSON.stringify(f.targets)}` : ""); return false; }
      // the very same solid, not just as much of it (a mirrored sketch would hold as much): every bit of each surface
      // lies on the other. (Not by booleans: on faces that lie on one another they're unreliable.)
      const gap = Math.max(farthest(made, shape), farthest(shape, made));
      if (!(gap <= Math.max(20 * tol, 0.02))) { D("differs by", gap); return false; }
      if (steps.length) {
        const solidSteps = plainSteps(steps);
        doc.features = [...tree.features, ...solidSteps];
        // (looked at as closely as the timeline does: this is what goes into it. Eight bevels that took a bite of the wall beside them passed here, and
        // failed there, until v0.28)
        const look = careful.look; careful.look = true; let r2: Awaited<ReturnType<typeof eng.evaluate>>; try { r2 = await eng.evaluate(doc); } finally { careful.look = look; }
        // (a round with nothing left to do: one before it ran on along its edge here, where on the imported solid the faces between are a hair apart.
        // Left out, if it's still the same part)
        const bad = r2.status.filter((s) => (s.error || s.warning) && !s.idle);
        if (bad.length) { D("steps on it failed", bad.map((s) => s.error ?? s.warning).join("; ")); return false; }
        idle = new Set(r2.status.filter((s) => s.idle).map((s) => s.id));
        const v2 = bodyVolume(eng, mt);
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

interface Base { shape: Shape; step?: Uint8Array; faces: number; discarded: number[]; mesh: { V: Float64Array; F: Int32Array; L: Int32Array; solidOf: Int32Array }; /** overlapping pieces fused in the B-rep: the mesh's volume isn't this solid's */ fused?: boolean;
  /** the tolerance its faces were stitched to: its STEP is read back at it */ stitch: number }
/**
 * Where fillets meet, the corner is the modeller's own: DadCAD's fillets round it their way, the file's CAD program its
 * way (SolidWorks' setback corners, say), and both are the same part. The mesh's corners on a corner taken out, and on
 * the fillets that meet there, may be off by a fifth of the fillet's size.
 */
function cornerSlack(p: Prepared, rec: Recognised): Map<number, number> {
  const out = new Map<number, number>();
  // (a round that eases into its faces, taken as the circle that fits it best: its points may be off by as much as that
  // circle is — see features.ts easingRounds)
  for (const b of rec.blends) if (b.slack) { const r = p.regions.find((x) => x.id === b.rid); if (r) for (const v of p.topo.verts(r.tris)) out.set(v, Math.max(out.get(v) ?? 0, b.slack)); }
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
  const drawn = turnedTree(prof, p.tol, units, BODY);
  if (!drawn) { L("turned: no sketch"); return null; }
  // the profile fully defined (constraints, round-number sizes) when that makes the same part, the numbers less round where a thin wall
  // would come out half a percent thicker or thinner for it (a tube 0.305 mm thick was 0.30, 1.5% of it gone); else as drawn
  const ways: [string, number][] = [["", 1], [", in finer numbers", 0.2]];
  for (const [how, k] of ways) {
    const def = defineTree(drawn.features, units, p.tol * k); if (!def.dimensions) continue;
    const t = await turnedCheck(p, rec, units, L, { ...drawn, features: def.features, defined: def.defined }, prof, ax, true);
    if (t) return t;
    L(`turned: the defined profile${how} didn't hold`);
  }
  return turnedCheck(p, rec, units, L, { ...drawn, defined: 0 }, prof, ax);
}
async function turnedCheck(p: Prepared, rec: Recognised, units: Units, L: (m: string) => void, tree: Tree & { pieces: number; splines: number; defined: number }, prof: NonNullable<ReturnType<typeof turnedProfile>>, ax: NonNullable<ReturnType<typeof turnedAxis>>, /** no further from the mesh's volume than half a percent (or half the tolerance all over, on a small part) */ strict = false) {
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
  const mt = meshTolFor(p.tol);
  const shape = bodyShape(eng);
  if (!shape) return null;
  const { volume: v, area } = measure(shape, mt);
  if ((globalThis as any).PIPEDBG) L(`turned faces: ${shape.faces.map((f) => f.geomType).join(",")}; thread at ${crestThreads.map((t) => { const d = sub(t.point, ax.o), h = dot(d, ax.a); return `${h.toFixed(2)},${Math.hypot(...sub(d, scale(ax.a, h))).toFixed(3)}`; }).join(" ")}`);
  // (a thread's own teeth are only reckoned)
  const slack = strict && !rec.threads.length && !prof.threads.length ? Math.max(5e-3 * expected, 0.5 * p.tol * area) : Math.max(5e-3 * expected, 2 * Math.max(2 * p.tol, 0.01) * area);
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
  const { off, dist: offDist } = offMesh(shape, { topo: p.topo, skip, tol: p.tol, limit: Math.max(0.05, 6 * p.tol) }, mt);
  const ms = measure(shape, mt);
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
    tree: tree.features, defined: tree.defined, faces: profileFaces(tree.features[0] as any), step: stepBytes(shape, "import"), off, offDist, threadTris,
    part: { V: Float32Array.from(ms.V), F: Uint32Array.from(ms.F) },
    steps: ok.map((t) => ({ ...t.feature, threadRid: t.threads[0] }) as unknown as Feature),
  };
}

/** the faces a profile sketch sweeps: its pieces, less the ones lying along the axis (its x axis) */
function profileFaces(sk: { points: { id: string; x: number; y: number }[]; entities: any[] }): number {
  const P = new Map(sk.points.map((q) => [q.id, q]));
  return sk.entities.filter((e) => !(e.kind === "line" && Math.abs(P.get(e.p1)!.y) < 1e-6 && Math.abs(P.get(e.p2)!.y) < 1e-6)).length;
}

/**
 * How hard it tries, counted in build-and-checks rather than seconds (a slower device takes longer and gets the same
 * part): another round to bring a part that's off the mesh's surface back onto it; trying failed steps' edges one by
 * one; leaving small failed rounds sharp without trying them one by one; stripping leftover fillets off the solid.
 */
const SURFACE_CHECKS = 6, SPLIT_CHECKS = 4, SOLO_CHECKS = 2, STRIP_CHECKS = 5, STRIP_FACES = 150;
/** how far off a check found the part: corners off the mesh, and the built part's triangles astray */
const offCount = (c: CheckResult) => c.off.length + [...c.offRegions.values()].reduce((a, b) => a + b, 0);

/**
 * What to change where the built part is off the mesh's surface (`off`: the mesh's corners it misses). A corner that
 * lies on a feature taken out of the solid (a fillet, a corner where fillets meet, a hole, a pocket) says that feature
 * doesn't go back on as it was: it stays in the solid. A corner only on kept faces says one of them is off (fitted to a
 * few scraps of facets, say): it's rebuilt from the facets, and any feature taken out beside it (which moved its edge)
 * stays in. A face or feature needs two corners off to count.
 */
function offCauses(p: Prepared, rec: Recognised, off: number[], adj: ReturnType<typeof regionAdjacency>, astray: Map<number, number> = new Map()) {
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
  // (a face the built part strays from, found the other way round, counts as much as two corners off it)
  const bad = new Set<number>(astray.keys());
  // (a corner on a feature taken out is that feature's doing, not that of the face it stands beside: counted against both, nine corners where four
  // rounds met on a plate took the other seventeen rounds, bevels and pockets on that plate with them)
  const theirs = new Set<number>(); for (const [r, vs] of hits) if (owner.has(r)) for (const v of vs) theirs.add(v);
  for (const [r, vs] of hits) if ((owner.has(r) ? vs.size : [...vs].filter((v) => !theirs.has(v)).length) >= 2) bad.add(r);
  const byId = new Map(p.regions.map((x) => [x.id, x])), beside = (r: number) => [...(adj.get(r)?.keys() ?? [])];
  // (its surface is right when its own corners lie on it, and there are enough of them to say so)
  const fits = (r: number) => { const g = byId.get(r), m = g?.model; return !!m && (m.type === "plane" || g!.tris.length >= 8) && g!.tris.every((t) => [0, 1, 2].every((k) => Math.abs(fit.distanceP(m, p.topo.vertex(p.topo.F[3 * t + k]))) <= 1.5 * p.tol)); };
  const loose = new Set<number>();
  for (const r of bad) {
    const mine = owner.get(r);
    if (mine) { mine.forEach(take); continue; }
    if (byId.get(r)?.model?.type !== "thread") loose.add(r);
  }
  // the faces that are off, by the ones that touch: where a feature was taken out beside one and every one of them fits its
  // own surface, it's the feature that's wrong (a hole with a pin standing in it, filled and drilled again, takes the
  // pin with it: sixteen good faces came back as 2,400 triangles), and that's all that's left in. Else both at once: the
  // features stay in, and the faces are rebuilt from their facets (waiting a round to see whether the first was enough
  // costs a whole build and check)
  while (loose.size) {
    const some = [loose.values().next().value as number]; loose.delete(some[0]);
    for (let i = 0; i < some.length; i++) for (const n of beside(some[i])) if (loose.delete(n)) some.push(n);
    const near = some.flatMap(beside).flatMap((n) => owner.get(n) ?? []);
    near.forEach(take);
    if (!near.length || !some.every(fits)) some.forEach((r) => out.regions.add(r));
  }
  // a ring of rounds that meet smoothly (the doubly-curved corners where rounds run into each other) goes off one
  // face at a time: once one is made facets, the next one round, joined to it without a crease, goes off on the next
  // build, and so on — a build and check each (the storage unit's 30 corner tori took three). They're made facets
  // together, now: the rounds of the same kind joined smoothly to one made facets this time, and those joined to them
  if (out.regions.size) {
    const kind = new Map(p.regions.map((x) => [x.id, x.model?.type]));
    const doubly = (r: number) => kind.get(r) === "torus" || kind.get(r) === "sphere";
    const SMOOTH = (20 * Math.PI) / 180;
    const queue = [...out.regions].filter(doubly);
    for (let i = 0; i < queue.length; i++) for (const [n, [ang]] of adj.get(queue[i]) ?? []) {
      if (out.regions.has(n) || kind.get(n) !== kind.get(queue[i]) || owner.has(n) || ang > SMOOTH) continue;
      out.regions.add(n); queue.push(n);
      [...(adj.get(n)?.keys() ?? [])].flatMap((x) => owner.get(x) ?? []).forEach(take);
    }
  }
  return out;
}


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
  return { ...p, topo, regions, solidOfPiece, meshVolume: Math.abs(meshVolumeOf(V, F)) + sagVolume(topo, regions) };
}

/**
 * One more level of features off the rebuilt solid: found on the mesh it was built from (every face of it known
 * exactly), taken out, the solid built again without them, and put back as steps ahead of `after`. Only if all of
 * that gives back the very same part (`volume`: what the solid and `after` made); null otherwise.
 */
async function stripLeftovers(p: Prepared, base: Base, after: Feature[], volume: number, excluded: Excluded, units: Units, name: string, L: (m: string) => void, knownBad: Set<number>, surface: SurfaceCheck, mt: number, keep: number[] = []) {
  const p2 = fromBase(p, base);
  // (faces that came back as facets then would again)
  const bad0 = new Set([...knownBad, ...base.discarded]);
  // fillets and chamfers only: threads are put back already, and holes and pockets that wouldn't go on wouldn't now
  const ex: Excluded = {
    blends: new Set(keep), holes: new Set(excluded.holes), pockets: new Set(excluded.pockets),
    threads: new Set(p2.regions.filter((r) => r.model?.type === "thread").map((r) => r.id)),
  };
  const solo = new Set<number>();
  let adjMemo: ReturnType<typeof regionAdjacency> | null = null;
  const adj = () => (adjMemo ??= regionAdjacency(p2.topo, triLabels(p2.topo, p2.regions)));
  const v1 = measure(base.shape, mt).volume;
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
    const quick = await validate(b2, feats, units, name, v1, mt);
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
    const check = await validate(b2, [...feats, ...after], units, name, volume, mt, surface);
    if (check.failed.size || !(Math.abs(check.volume - volume) <= Math.max(1e-3 * volume, 0.5))) { L("strip: the steps after them won't go on"); return null; }
    if (check.off.length >= 2 || check.offRegions.size) { L(`strip: ${check.off.length} points off the mesh, ${check.offRegions.size} faces astray`); return null; }
    const tree = await treeFor(b2.shape, [...feats, ...after], units, check.volume, p2.tol, mt);
    return { base: b2, p: p2, steps: feats, infos: steps, rec, tree, volume: check.volume };
  }
  return null;
}

function buildBase(p: Prepared, rec: Recognised, maxFacets?: number, patchWork?: number, knownBad?: Iterable<number>, culprits?: Set<number>, onProgress?: (f: number) => void): Base | null {
  return within(() => builtBase(p, rec, maxFacets, patchWork, knownBad, culprits, onProgress), (b) => [b?.shape]);
}
function builtBase(p: Prepared, rec: Recognised, maxFacets?: number, patchWork?: number, knownBad?: Iterable<number>, culprits?: Set<number>, onProgress?: (f: number) => void): Base | null {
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
  const res = build({ V, F, L, models, shellOf, solidOf, tol: p.tol, scale: p.topo.scale, patchWork, discarded: knownBad, maxFacets: maxFacets ?? Math.max(20000, looseTris, Math.round(0.2 * F.length / 3)) }, onProgress);
  mark("brep");
  // (a solid with no faces is no solid: never pass one on)
  if (!res.shape || !res.solids || !res.shape.faces.length) { res.shape?.delete(); return null; }
  return { shape: res.shape, faces: res.shape.faces.length, discarded: [...res.discarded], mesh: { V: V as Float64Array, F: F as Int32Array, L: L as Int32Array, solidOf }, ...(res.fused ? { fused: true } : {}), stitch: res.stitch ?? stitchTol(p.tol) };
}
/** the rebuilt solid as a STEP file (written once) */
function stepOf(b: Base): Uint8Array {
  if (!b.step) { b.step = stepBytes(b.shape, "import"); builtShapes.set(b.step, b.shape); }
  return b.step;
}
/** a result's solid as built, by its STEP bytes (while they're held): Make this a step starts from it next time */
export const builtShapes = new WeakMap<Uint8Array, Shape>();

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
      // (SMLib can fail to find the nearest point on an odd edge: that edge just isn't the one — until v0.26 the whole
      // import fell over, "SmApiEdgeClosestPoint failed", on a clip from Thingiverse)
      for (const ed of edges) { let d = Infinity; try { d = K.distance(v, ed); } catch { continue; } if (d < bd) { bd = d; best = ed; } }
      v.delete();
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
    refused.add(roundKey(tryStep)); // (a guess: the first no will do)
    const r = await eng.evaluate(doc);
    const stt = r.status.find((x) => x.id === st.id);
    if (stt && !stt.error && !stt.warning) { refused.delete(roundKey(tryStep)); st.edges = tryStep.edges; any = true; }
  }
  return any;
}

/**
 * What a tapped hole may be off by in the quick check, where it's cut as a plain hole of its thread's size against
 * the crest as the facets gave it: a fiftieth of the pitch all round its wall (a jam nut's M42x3 hole is most of the
 * part, and 0.03 mm on its radius was more than the whole part's 0.4%: the thread was dropped, and the nut came in
 * with a plain hole, until v0.27).
 */
const tapSlack = (rec: Recognised) => rec.holes.reduce((a, h) => a + (h.tapped ? Math.PI * h.diameter * Math.max(h.depth, h.tapped.pitch) * 0.02 * h.tapped.pitch : 0), 0);
/** the threads of tapped holes: steps of their own when their holes aren't */
const tapsOf = (rec: Recognised) => rec.holes.filter((h) => h.tapped).map((h) => h.tapped!);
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

/** what a check found: steps that failed, whether the volume held, and where the part is off the mesh's surface */
export interface CheckResult {
  failed: Set<string>; volumeOk: boolean; volume: number;
  /** steps that had nothing left to do: left out of the timeline */
  idle?: Set<string>;
  /** the solid didn't read back from its STEP (as the import step keeps it): nothing on it can be checked */
  unreadable?: string;
  /** the mesh's corners the part misses (by more than the limit), and how far each is off */
  off: number[]; offDist: Map<number, number>;
  /** regions the built part strays from, found the other way round (its own surface against the mesh), and how many
   *  of its triangles each */
  offRegions: Map<number, number>;
  /** for the review: mesh corners standing in for the spots the built part strays, and how far */
  strays: [number, number][];
  /** the built part's own triangles (for the review's mesh / part flip) */
  part?: { V: Float32Array; F: Uint32Array };
}

/**
 * Rounds and bevels the kernel has said no to in this import, after trying hard. The solid is built and checked several
 * times over, each time a little different, and most of what's refused is refused every time: from then on the first no
 * is enough. (Trying hard each time took the Voron front idler from 86 s to over four minutes.)
 */
const refused = new Set<string>();
const isRound = (f: Feature) => f.type === "fillet" || f.type === "chamfer";
const roundKey = (f: any) => [f.type, f.radius ?? f.distance, f.distance2 ?? "", ...(f.edges ?? []).map((e: any) => e.p.map((x: number) => x.toFixed(3)).join(",")).sort()].join("|");

/** put the steps on the rebuilt solid with DadCAD's own engine: which fail, does the result match the mesh, and where not?
 *  (a kernel error on the way — not a step failing, the check itself — fails every step, as a check that can't be
 *  made: the rounds go on without them, rather than the whole import falling over. A WebAssembly trap isn't caught:
 *  the kernel can't be trusted after one, and the worker it ran in is ended) */
async function validate(base: Base, steps: Feature[], units: Units, name: string, meshVolume: number, mt: number, surface?: SurfaceCheck): Promise<CheckResult> {
  try { return await within(() => validateOnce(base, steps, units, name, meshVolume, mt, surface), () => importsHeld()); }
  catch (e: any) {
    if (K.fell?.()) throw e;
    if ((globalThis as any).PIPEDBG) console.log("   the check itself failed:", e?.message ?? e);
    return { failed: new Set(steps.map((s) => s.id)), volumeOk: false, volume: NaN, off: [], offDist: new Map(), offRegions: new Map(), strays: [] };
  }
}
async function validateOnce(base: Base, steps: Feature[], units: Units, name: string, meshVolume: number, mt: number, surface?: SurfaceCheck): Promise<CheckResult> {
  const eng = new Engine("preview"); eng.meshes = false;
  eng.hurry = (f) => isRound(f) && refused.has(roundKey(f));
  const doc = newDoc("check", units);
  const imp: ImportFeature = { id: BODY, name: "Import", type: "import", format: "step", fileName: name, data: b64(stepOf(base)), tol: base.stitch };
  // (the engine reads the solid back from the file the import step keeps, as the app does — a ball's seam can come
  // back elsewhere, and a fillet that goes on in memory can fail on the part you get; it keeps what it read for the
  // next check of the same solid)
  // threads are drawn on plain cylinders in the quick engine: check the shape without them, then that they go on
  const solidSteps = plainSteps(steps);
  doc.features = [imp, ...solidSteps];
  const failed = new Set<string>();
  const r = await eng.evaluate(doc);
  (globalThis as any).ONCHECK?.(imp, solidSteps, r.status);
  if ((globalThis as any).PIPEDBG) console.log("   validate times:", r.status.map((s) => `${(steps.find((x) => x.id === s.id)?.name ?? s.id).slice(0, 18)} ${Math.round(s.ms)}`).join(", "));
  // (a round that found its edge gone already, with an earlier one that ran on round to it, did no harm and no work)
  const idle = new Set(r.status.filter((s) => s.idle).map((s) => s.id));
  for (const s of r.status) if ((s.error || s.warning) && s.id !== BODY && !s.idle && !s.shy) {
    failed.add(s.id);
    const f = solidSteps.find((x) => x.id === s.id); if (f && isRound(f)) refused.add(roundKey(f));
    if ((globalThis as any).PIPEDBG) console.log("   step failed:", steps.find((x) => x.id === s.id)?.name, s.error ?? s.warning, JSON.stringify((steps.find((x) => x.id === s.id) as any)?.edges ?? "").slice(0, 200));
  }
  const none: CheckResult = { failed: new Set(steps.map((s) => s.id)), volumeOk: false, volume: NaN, off: [], offDist: new Map(), offRegions: new Map(), strays: [] };
  // (a solid that won't read back from its STEP fails whatever's put on it: that's the solid's doing, not the steps')
  const unread = r.status.find((s) => s.id === BODY)?.error;
  if (unread) return { ...none, unreadable: unread };
  // a fillet that won't go on where its round runs on past the edges found for it (round a clip, on down its neck):
  // tried again with the edges it runs into at its ends, along the same face
  // (with any steps that failed left off: the engine leaves the part as it was before them. Kept from before the trying, which leaves the engine with
  // one round alone on the bare solid: that was what got held to the mesh until v0.28, so every step was "off", and good ones were dropped, or
  // found again one by one)
  let shape = bodyShape(eng);
  if (failed.size && await extendFailedBlends(eng, doc, imp, solidSteps, failed)) {
    doc.features = [imp, ...solidSteps];
    const r2 = await eng.evaluate(doc);
    failed.clear();
    idle.clear(); for (const s of r2.status) if (s.idle) idle.add(s.id);
    for (const s of r2.status) if ((s.error || s.warning) && s.id !== BODY && !s.idle && !s.shy) failed.add(s.id);
    shape = bodyShape(eng);
  }
  if (!shape) return none;
  // (every face made isn't a solid read: a piece that didn't close when read back is a sheet — drawn, and counted by
  // the triangles' volume below, but nothing to build on. The Prusa z-axis top's second part came in so until v0.27)
  const inSolids = shape.solids().reduce((n, x) => n + x.faces.length, 0);
  if (inSolids < shape.faces.length) return { ...none, unreadable: `${shape.faces.length - inSolids} of its ${shape.faces.length} faces didn't close into a solid when it was read back` };
  // (the volume comes from the triangles the surface check meshes anyway: milliseconds, not the kernel's seconds)
  const ms = measure(shape, mt);
  const volume = ms.volume;
  const volumeOk = Math.abs(volume - meshVolume) <= Math.max(0.004 * meshVolume, 0.5) + (surface?.volSlack ?? 0);
  if ((globalThis as any).DBG || (globalThis as any).PIPEDBG) {
    console.log("validate: volume", volume, "mesh", meshVolume, volumeOk);
    if (!volumeOk) for (let k = 0; k <= solidSteps.length; k++) {
      doc.features = [imp, ...solidSteps.slice(0, k)];
      await eng.evaluate(doc);
      console.log("   after", k, k ? solidSteps[k - 1].name : "base", bodyShape(eng) ? measure(bodyShape(eng)!, mt).volume.toFixed(2) : "-", JSON.stringify(solidSteps[k - 1] ?? {}).slice(0, 400));
    }
  }
  // the surface, not just the volume: a corner rebuilt wrong both ways holds as much as the mesh does — and when the
  // volume is off, the surface says where, so only what's wrong stays in the solid
  // (the other way round only to say where, when something's off: when nothing is, it's the same answer)
  const sc: OffResult = surface && !(globalThis as any).M2S_NOSURFACE ? offMesh(shape, surface, mt, !volumeOk) : { off: [], dist: new Map(), regions: new Map(), strays: [] };
  if (surface && volumeOk && sc.off.length >= 2 && !(globalThis as any).M2S_NOSURFACE) {
    const two = offMesh(shape, surface, mt, true);
    sc.regions = two.regions; sc.strays = two.strays;
  }
  const threads = steps.filter(isThreaded);
  if (threads.length) {
    doc.features = [imp, ...steps.filter((s) => !failed.has(s.id))];
    const r2 = await eng.evaluate(doc);
    for (const s of r2.status) if (s.error && threads.some((t) => t.id === s.id)) failed.add(s.id);
  }
  // (while it looks for steps the import doesn't have each round looked at as closely as the timeline does (`careful.look`): the mesh says what's
  // right. What it settles on is built once the timeline's way: a step that's refused there is no step. Two bevels on a plate whose lettering is
  // folded over itself went into the timeline, and failed there, until v0.28)
  if (!failed.size && volumeOk && solidSteps.some(isRound)) {
    careful.look = true;
    try {
      const again = new Engine("preview"); again.meshes = false; doc.features = [imp, ...solidSteps];
      for (const s of (await again.evaluate(doc)).status) if ((s.error || s.warning) && s.id !== BODY && !s.idle && !s.shy) { failed.add(s.id); if ((globalThis as any).PIPEDBG) console.log("   refused as the timeline builds it:", solidSteps.find((x) => x.id === s.id)?.name, s.error ?? s.warning); }
    } finally { careful.look = false; }
  }
  return { failed, idle, volumeOk, volume, off: sc.off, offDist: sc.dist, offRegions: sc.regions, strays: sc.strays, part: { V: Float32Array.from(ms.V), F: Uint32Array.from(ms.F) } };
}

/** what the surface check measures: the mesh's own corners (on the part's true surface), and how far off counts */
interface SurfaceCheck {
  topo: Topo; skip: Set<number>; limit: number; tol: number; loose?: Map<number, number>;
  /** volume the check allows on top of its own: a tapped hole is checked as a plain hole of its thread's size, the
   *  mesh's crest read off facets */
  volSlack?: number;
  /** for the check the other way round (the built part's surface against the mesh): each triangle's region, the
   *  regions' surfaces, and the mesh ready to measure against */
  labels?: Int32Array; models?: Map<number, fit.Model | null>; near?: () => Nearest;
}
interface OffResult { off: number[]; dist: Map<number, number>; regions: Map<number, number>; strays: [number, number][] }
/** the tolerance the built part is meshed to for the surface check: a third of the limit, which the limit allows for */
const meshTolFor = (tol: number) => Math.max(tol, Math.max(0.05, 6 * tol) / 3);
/**
 * Where the built part and the mesh part ways, both ways round, in one look:
 *  - the mesh's corners farther from the built part than `limit`. The corners lie on the surface the part was drawn
 *    with; the built part is meshed finely and measured against them (its own triangles cut across rounds by up to its
 *    meshing tolerance, which the limit allows for);
 *  - the built part's own surface farther than that from the mesh — each of its triangles measured against the mesh's
 *    triangles and the true surface of the face under it. This finds a face built wrong even where a wrong face beside
 *    it happens to pass by the corners (which used to cost a whole build and check per face uncovered).
 * Corners on a thread are skipped: a thread drawn by DadCAD differs from the file's by a little everywhere, and its
 * volume is checked instead. Freeform patches are only close to the mesh, so they aren't measured the second way.
 */
function offMesh(shape: Shape, s: SurfaceCheck, mt: number, other = true): OffResult {
  const t0 = Date.now();
  const ms = measure(shape, mt);
  const t1 = Date.now();
  const near = new Nearest({ V: ms.V, F: ms.F });
  const t2 = Date.now();
  let off: number[] = [];
  const dist = new Map<number, number>();
  const T = s.topo;
  for (let v = 0; v < T.V.length / 3; v++) {
    if (s.skip.has(v)) continue;
    const p = T.vertex(v);
    if (!near.within(p, Math.max(s.limit, s.loose?.get(v) ?? 0) + mt)) { off.push(v); dist.set(v, near.distance(p, 20 * s.limit)); }
  }
  // (corners where the mesh's surface doubles back on itself are no surface of the part's: see doubledBack)
  if (off.length) {
    const mesh = s.near?.() ?? new Nearest({ V: T.V, F: T.F });
    const fold = new Set(off.filter((v) => doubledBack(T, mesh, v, Math.max(2 * s.tol, 1e-4))));
    if (fold.size) { for (const v of fold) dist.delete(v); off = off.filter((v) => !fold.has(v)); }
  }
  const t3 = Date.now();
  const regions = new Map<number, number>(), strays: [number, number][] = [];
  if (other && s.labels && s.models && s.near) {
    const mesh = s.near(), V = ms.V, F = ms.F, lim = s.limit + mt, c: V3 = [0, 0, 0];
    const seen = new Set<number>(), middle = (t: number) => { for (let k = 0; k < 3; k++) c[k] = (V[3 * F[t] + k] + V[3 * F[t + 1] + k] + V[3 * F[t + 2] + k]) / 3; };
    for (const g of ms.groups) {
      const astray = new Map<number, number>(), well: number[] = [];
      for (let t = g.start; t < g.start + g.count; t += 3) {   // (runs of corners, three to a triangle)
        middle(t);
        if (mesh.within(c, lim)) { well.push(t); continue; }
        const hit = mesh.nearest(c, 20 * s.limit);
        if (hit.t < 0) continue;
        const r = s.labels[hit.t], m = s.models.get(r);
        if (!m || m.type === "thread") continue;
        let slack = 0, skip = false, nv = -1, nd = Infinity;
        for (let k = 0; k < 3; k++) {
          const v = T.F[3 * hit.t + k];
          if (s.skip.has(v)) skip = true;
          slack = Math.max(slack, s.loose?.get(v) ?? 0);
          const q = T.vertex(v), d = Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2]);
          if (d < nd) { nd = d; nv = v; }
        }
        if (skip) continue;
        // (the mesh's triangles cut across its own rounds: a point on the true surface lies off the triangle by up to its
        // sag, which is about half as much again as its middle lies off the face's surface. Not "on the face's surface"
        // alone: a face trimmed to the wrong part of its cylinder or torus is on its surface, and nowhere near the mesh)
        const tc = [T.TC[3 * hit.t], T.TC[3 * hit.t + 1], T.TC[3 * hit.t + 2]];
        const sag = 1.5 * Math.abs(fit.distance1(m, tc[0], tc[1], tc[2]));
        const d = hit.d;
        if (d <= lim + sag + slack) continue;
        astray.set(r, (astray.get(r) ?? 0) + 1);
        if (!seen.has(nv)) { seen.add(nv); strays.push([nv, d]); }
      }
      const far = [...astray.values()].reduce((a, b) => a + b, 0);
      if (!far) continue;
      // (whose face it is: the region the rest of it lies on, not the ones its stray part happens to pass by — a patch whose
      // outline doubled back had the top, the bottom and the wall beside it made facets, and stayed as it was)
      const home = new Map<number, number>(), step = Math.max(1, Math.ceil(well.length / 200));
      for (let i = 0; i < well.length; i += step) { middle(well[i]); const h = mesh.nearest(c, lim).t; if (h >= 0) home.set(s.labels[h], (home.get(s.labels[h]) ?? 0) + 1); }
      const most = Math.max(0, ...home.values());
      if (most) for (const [r, n] of home) { if (n >= 0.3 * most && s.models.get(r)?.type !== "thread") regions.set(r, Math.max(regions.get(r) ?? 0, far)); }
      else for (const [r, n] of astray) regions.set(r, (regions.get(r) ?? 0) + n);
    }
    // (a stray triangle or two is the mesher's, not a face built wrong)
    for (const [r, n] of regions) if (n < 3) regions.delete(r);
  }
  if ((globalThis as any).PIPEDBG) console.log(`   surface check: mesh ${t1 - t0} ms (${ms.F.length / 3} triangles), grid ${t2 - t1} ms, ${T.V.length / 3} corners ${t3 - t2} ms, the other way ${Date.now() - t3} ms: ${off.length} corners off, ${regions.size} faces astray (${[...regions].map(([r, n]) => `${r}:${n}`).join(" ")})`);
  return { off, dist, regions, strays };
}

/**
 * A corner where the mesh's surface doubles back on itself: two of its sheets lie on each other, facing apart — a crack
 * of no width left inside the part (a pocket's wall run on below its floor and back up, where a quick modeller filled
 * the bottom of a cut with a disc and never merged the two), or a flap of no thickness left outside it. A solid has no
 * surface there, rightly, so the part isn't held to those corners. (A real edge never folds this far: faces meeting at
 * under 2° make no edge a printer could make.)
 */
function doubledBack(T: Topo, near: Nearest, v: number, eps: number): boolean {
  const ts = near.around(T.vertex(v), eps), N = T.TN;
  for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) {
    const a = 3 * ts[i], b = 3 * ts[j];
    if (N[a] * N[b] + N[a + 1] * N[b + 1] + N[a + 2] * N[b + 2] < -0.9995) return true;
  }
  return false;
}

/** the rebuilt body as the engine left it */
function bodyShape(eng: Engine): Shape | undefined { return (eng as any).state.get(BODY)?.shape as Shape | undefined; }
/** the rebuilt body's volume, from its triangles (see measure.ts) */
function bodyVolume(eng: Engine, mt: number): number {
  const s = bodyShape(eng);
  try { return s ? measure(s, mt).volume : 0; } catch { return NaN; }
}

/** what a recognition takes out, as a key: the same key, the same rebuilt solid */
function recSignature(r: Recognised): string {
  return [r.blends.map((b) => b.rid).sort((a, b) => a - b).join(","), r.corners.slice().sort((a, b) => a - b).join(","),
    r.holes.map((h) => h.remove[0]).sort((a, b) => a - b).join(","), r.pockets.map((k) => k.floor).sort((a, b) => a - b).join(",")].join("|");
}
