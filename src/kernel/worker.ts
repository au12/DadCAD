/// <reference lib="webworker" />
// Kernel worker: hosts the geometry kernel (SMLib, built from source as WASMLib, through the kernel interface in ./geom)
// off the UI thread (sketches whose sizes follow parameters are re-solved here too, with the same solver the
// sketcher uses).
import wasmlibWasm from "wasmlib/wasmlib.wasm?url";
import fontUrl from "../assets/fonts/Roboto-Bold.ttf?url";
import manifoldWasm from "manifold-3d/manifold.wasm?url";
import { fastModule, initFast } from "./fastbool";
import { setJoinWasm, shareManifold } from "../mesh2solid/join";
import { K, useKernel } from "./geom";
import { kernelFell, loadWasmlib, restartWasmlib, wasmlibModule } from "./geom/wasmlib";
import { loadFont } from "./font";
import { adjustThreads, Engine, errMsg, forgetImports, importsHeld, meshBody, threadedSolid, type BodyMesh, type Detail } from "./engine";
import { gauge } from "./gauge";
import { forgetTrials, trialEngine, trialPrint, trialSpot } from "./trialrun";
import { minorDiameter } from "../core/threads";
import { setTextFont } from "./text";
import { idbShapeStore } from "./shapestore";

// two engines: the quick-look one for the view (threads and knurls drawn on plain surfaces), and the full one that
// builds them for real — for exports, or for the view when the "real threads" setting is on. Each keeps its own cache.
/** (the page is told which step is being built: one that never ends can be stopped from there) */
const watched = (e: Engine) => { e.onStep = (id) => (self as any).postMessage({ at: id }); return e; };
let quick = watched(new Engine("preview")), full = watched(new Engine("full", idbShapeStore()));
/** the engine whose result is on screen (picks, measures and projections must use the same shapes) */
let engine = quick;
let lastDoc: any = null;
/** the last evaluation was a quick mesh preview (a drag): the engine's shapes are the step before it, so anything that
reads them builds the exact result first */
let quickShown = false;
/** the mesh of each body as last sent to the page (by object: the engine hands back the same one while unchanged) */
const sent = new Map<string, BodyMesh>();
/** threads loosened for the printer (Automatically Adjust Tolerances): its own engine, so the view's stays as it is */
let adjusted: Engine | null = null, adjustedKey = "";
/**
 * Exports are always full detail: build it from the document on screen, if the view drew any quick-look detail.
 * `threadExtra` (mm per side) builds it with every thread's clearance opened up by that much.
 */
async function forExport(threadExtra = 0): Promise<{ eng: Engine; built: boolean; ms: number; threads: number }> {
  if (threadExtra > 0 && lastDoc) {
    const a = adjustThreads(lastDoc, threadExtra);
    if (a.count) {
      const t = performance.now();
      adjusted ??= watched(new Engine("full", idbShapeStore()));
      const key = JSON.stringify(a.doc);
      if (key !== adjustedKey) { await adjusted.evaluate(a.doc); adjustedKey = key; }
      return { eng: adjusted, built: true, ms: Math.round(performance.now() - t), threads: a.count };
    }
  }
  if (engine === full || !engine.hasCosmetic || !lastDoc) return { eng: engine, built: false, ms: 0, threads: 0 };
  const t = performance.now();
  if (full.doc !== lastDoc) await full.evaluate(lastDoc);
  return { eng: full, built: true, ms: Math.round(performance.now() - t), threads: 0 };
}
let ready: Promise<void> | null = null;

function init() {
  if (!ready) {
    ready = (async () => {
      // (Manifold, for quick previews while dragging, loads alongside; if it can't, drags just build exactly)
      const fast = initFast(manifoldWasm).catch((e) => console.warn("quick previews unavailable", e));
      // (and to join an STL's stacked pieces when one is brought in as a mesh)
      setJoinWasm(manifoldWasm);
      useKernel(await loadWasmlib(wasmlibWasm));
      K.track?.(true);
      try { setTextFont(await loadFont(fontUrl)); } catch (e) { console.warn("font load failed", e); }
      await fast;
      // (what cuts and joins a mesh kept as a mesh, too)
      const manifold = fastModule(); if (manifold) { shareManifold(manifold); K.meshes?.(manifold); }
    })();
  }
  return ready;
}

function transferables(bodies: BodyMesh[]): Transferable[] {
  const out: Transferable[] = [];
  for (const b of bodies) { out.push(b.vertices.buffer, b.normals.buffer, b.triangles.buffer, b.faceGroups.buffer, b.edges.buffer, b.edgeGroups.buffer); if (b.cosmetic) out.push(b.cosmetic.buffer); if (b.edgeJoin) out.push(b.edgeJoin.buffer); }
  return out;
}
function cloneBodies(bodies: BodyMesh[]): BodyMesh[] {
  // meshes are cached in the engine – send copies so the cache stays intact after transfer
  return bodies.map((b) => ({
    ...b, vertices: b.vertices.slice(), normals: b.normals.slice(), triangles: b.triangles.slice(),
    faceGroups: b.faceGroups.slice(), edges: b.edges.slice(), edgeGroups: b.edgeGroups.slice(), cosmetic: b.cosmetic?.slice(), edgeJoin: b.edgeJoin?.slice(),
  }));
}

/**
 * The kernel fell over inside a call: what it holds can't be trusted any more (see `fell` in geom/wasmlib). A fresh one
 * is started, everything built on the old one is dropped, and the part on screen is built again on it. (The step that
 * stopped it is left out from then on, with a message on it, until it or something before it changes.)
 */
async function startAfresh(rebuild: boolean) {
  const f = engine === full;
  await restartWasmlib();
  forgetImports();
  quick = watched(new Engine("preview")); full = watched(new Engine("full", idbShapeStore())); adjusted = null; adjustedKey = ""; forgetTrials();
  engine = f ? full : quick;
  if (rebuild && lastDoc) { await engine.evaluate(lastDoc); quickShown = false; }
}

// (one at a time: a kernel being started again must not have another request run on it half-way)
let turn: Promise<void> = Promise.resolve();
self.onmessage = (ev: MessageEvent) => { turn = turn.then(() => serve(ev.data)); };

async function serve({ id, cmd, args }: { id: number; cmd: string; args: any }) {
  const send = (result: any, transfer: Transferable[]) => (self as any).postMessage({ id, ok: true, result }, transfer);
  try {
    await init();
    for (let tries = 0; ; tries++) {
      let answer: { result: any; transfer: Transferable[] } | null = null, why: unknown = null;
      try { await run(cmd, args, (result, transfer = []) => { answer = { result, transfer }; }); } catch (e) { why = e; }
      if (!kernelFell()) {
        if (!why) send(answer!.result, answer!.transfer);
        // (what was made on the way, and what's no longer kept, goes now: see `alive` in geom/wasmlib)
        K.tidy?.((function* () { for (const e of [quick, full, adjusted, trialEngine()]) if (e) yield* e.holds(); yield* importsHeld(); })(), [...engine.state.values()].map((b) => b.shape));
        if (why) throw why;
        // now that the view has it: keep the slow results for next time
        if (cmd === "evaluate") setTimeout(() => { engine.flushSaves().catch(() => {}); }, 30);
        return;
      }
      // (a part can hold more than one such step: each is found, and left out, in turn)
      const last = tries >= (cmd === "evaluate" ? 6 : 1);
      await startAfresh(cmd !== "evaluate" || last);
      if (last) throw new Error("The shape engine stopped at this and had to be started again");
    }
  } catch (e: any) {
    (self as any).postMessage({ id, ok: false, error: errMsg(e) });
  }
}

async function run(cmd: string, args: any, reply: (result: any, transfer?: Transferable[]) => void): Promise<void> {
  if (quickShown && cmd !== "evaluate" && lastDoc) { await engine.evaluate(lastDoc); quickShown = false; }
  switch (cmd) {
    case "init": return reply(true);
    // (Check everything: a part whose size is known)
    case "selftest": { const b = K.box(40, 30, 20), v = b.volume(); b.delete(); return reply(v); }
    case "evaluate": {
      engine = (args.detail as Detail) === "full" ? full : quick;
      lastDoc = args.doc;
      const r = await engine.evaluate(args.doc, { fast: !!args.fast, leaveOut: args.leaveOut, again: args.again });
      quickShown = !!r.fast;
      // bodies the page already has (the same mesh as last sent) go as a stub: no copy, no transfer, no re-upload
      if (args.fresh) sent.clear();
      const fresh = r.bodies.filter((b) => sent.get(b.id) !== b);
      for (const b of fresh) sent.set(b.id, b);
      for (const id of [...sent.keys()]) if (!r.bodies.some((b) => b.id === id)) sent.delete(id);
      const copies = new Map(cloneBodies(fresh).map((b) => [b.id, b]));
      const bodies = r.bodies.map((b) => copies.get(b.id) ?? ({ id: b.id, same: true } as unknown as BodyMesh));
      return reply({ ...r, bodies }, transferables([...copies.values()]));
    }
    case "faceInfo": return reply(engine.faceInfo(args.body, args.index));
    case "about": return reply(engine.about(args.body, args.kind, args.index, args.p));
    case "edgeInfo": return reply(engine.edgeInfo(args.body, args.index));
    case "project": return reply(engine.project(args.items, args.plane));
    case "properties": return reply(engine.properties(args.ids, args.density));
    case "measure": return reply(engine.measure(args.a, args.b));
    case "interference": return reply(engine.interference(args.ids));
    case "clearance": return reply(engine.clearance(args.ids, args.gap));
    case "faceOutline": return reply(engine.faceOutline(args.body, args.index));
    case "solidCheck": return reply(engine.solidCheck(args.ids));
    case "printIssues": return reply(engine.printIssues(args.ids, args.maxAngle, args.o));
    case "prepareExport": {
      // build the full detail now (it can take a while) and say which steps came out differently
      const before = new Map(engine.chain.map((c) => [c.status.id, c.status]));
      const { eng, built, ms, threads } = await forExport(args.threadExtra ?? 0);
      const problems = built ? eng.chain.map((c) => c.status).filter((s) => s.error && !before.get(s.id)?.error).map((s) => ({ id: s.id, error: s.error! })) : [];
      return reply({ built, ms, problems, threads });
    }
    case "exportMesh": {
      const m = (await forExport(args.threadExtra ?? 0)).eng.exportMesh(args.ids, args.quality, args.holeComp ?? 0, args.sideComp ?? args.holeComp ?? 0);
      return reply(m, transferables(m));
    }
    // a spot of the part to print on its own, in several sizes (trialrun.ts), and the prints that measure the printer (gauge.ts)
    case "trialSpot": return reply(await trialSpot(engine, args.body, args.index, args.p, args.room));
    case "trialPrint": { const t = await trialPrint((await forExport()).eng, args.body, args.spot, args.steps, args.adjust); return reply(t, transferables([t.mesh])); }
    case "gauge": {
      const g = gauge(args.kind, (major, pitch, length, offset) => threadedSolid({ major, pitch, minor: minorDiameter(major, pitch) }, length, offset));
      const m = g.map((x) => ({ name: x.name, mesh: meshBody(x.name, { shape: x.shape, threaded: args.kind === "thread" } as any, "normal", true), volume: x.shape.volume() }));
      return reply(m, transferables(m.map((x) => x.mesh)));
    }
    case "exportSTEP": {
      const blob = (await forExport()).eng.exportSTEP(args.items);
      return reply(await blob.arrayBuffer());
    }
    // (for the tests: a call that never comes back, and the kernel falling over, as bugs in it would have it)
    case "hang": if (args.at) (self as any).postMessage({ at: args.at }); for (;;);
    case "fall": (wasmlibModule() as any).brepFaces(0xfffffff0); return reply(true);
    default: throw new Error("Unknown command " + cmd);
  }
}
