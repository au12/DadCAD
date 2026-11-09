/// <reference lib="webworker" />
// Kernel worker: hosts the geometry kernel (SMLib, built from source as WASMLib, through the kernel interface in ./geom)
// off the UI thread (sketches whose sizes follow parameters are re-solved here too, with the same solver the
// sketcher uses). OpenCascade is only loaded when a file needs it: STEP the WASMLib backend can't read itself, and
// OpenCascade's own BRep files (mesh import's rebuilt solids, bodies imported before v0.16).
import wasmlibWasm from "wasmlib/wasmlib.wasm?url";
import fontUrl from "../assets/fonts/Roboto-Bold.ttf?url";
import manifoldWasm from "manifold-3d/manifold.wasm?url";
import { initFast } from "./fastbool";
import { useKernel } from "./geom";
import { loadWasmlib, setOcctLoader } from "./geom/wasmlib";
import { loadFont } from "./font";
import { adjustThreads, Engine, errMsg, type BodyMesh, type Detail } from "./engine";
import { setTextFont } from "./text";
import { idbShapeStore } from "./shapestore";

// two engines: the quick-look one for the view (threads and knurls drawn on plain surfaces), and the full one that
// builds them for real — for exports, or for the view when the "real threads" setting is on. Each keeps its own cache.
const quick = new Engine("preview"), full = new Engine("full", idbShapeStore());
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
      adjusted ??= new Engine("full", idbShapeStore());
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
      useKernel(await loadWasmlib(wasmlibWasm));
      setOcctLoader(async () => {
        const [{ default: opencascade }, { default: ocWasm }, { occtKernel }] = await Promise.all([
          import("replicad-opencascadejs"), import("replicad-opencascadejs/wasm?url"), import("./geom/occt")]);
        return occtKernel(await (opencascade as any)({ locateFile: () => ocWasm }));
      });
      try { setTextFont(await loadFont(fontUrl)); } catch (e) { console.warn("font load failed", e); }
      await fast;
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

self.onmessage = async (ev: MessageEvent) => {
  const { id, cmd, args } = ev.data;
  const reply = (result: any, transfer: Transferable[] = []) => (self as any).postMessage({ id, ok: true, result }, transfer);
  try {
    await init();
    if (quickShown && cmd !== "evaluate" && lastDoc) { await engine.evaluate(lastDoc); quickShown = false; }
    switch (cmd) {
      case "init": return reply(true);
      case "evaluate": {
        engine = (args.detail as Detail) === "full" ? full : quick;
        lastDoc = args.doc;
        const r = await engine.evaluate(args.doc, { fast: !!args.fast });
        quickShown = !!r.fast;
        // bodies the page already has (the same mesh as last sent) go as a stub: no copy, no transfer, no re-upload
        if (args.fresh) sent.clear();
        const fresh = r.bodies.filter((b) => sent.get(b.id) !== b);
        for (const b of fresh) sent.set(b.id, b);
        for (const id of [...sent.keys()]) if (!r.bodies.some((b) => b.id === id)) sent.delete(id);
        const copies = new Map(cloneBodies(fresh).map((b) => [b.id, b]));
        const bodies = r.bodies.map((b) => copies.get(b.id) ?? ({ id: b.id, same: true } as unknown as BodyMesh));
        reply({ ...r, bodies }, transferables([...copies.values()]));
        // now that the view has it: keep the slow results for next time
        setTimeout(() => { engine.flushSaves().catch(() => {}); }, 30);
        return;
      }
      case "faceInfo": return reply(engine.faceInfo(args.body, args.index));
      case "edgeInfo": return reply(engine.edgeInfo(args.body, args.index));
      case "project": return reply(engine.project(args.items, args.plane));
      case "properties": return reply(engine.properties(args.ids, args.density));
      case "measure": return reply(engine.measure(args.a, args.b));
      case "interference": return reply(engine.interference(args.ids));
      case "clearance": return reply(engine.clearance(args.ids, args.gap));
      case "faceOutline": return reply(engine.faceOutline(args.body, args.index));
      case "solidCheck": return reply(engine.solidCheck(args.ids));
      case "printIssues": return reply(engine.printIssues(args.ids, args.maxAngle));
      case "prepareExport": {
        // build the full detail now (it can take a while) and say which steps came out differently
        const before = new Map(engine.chain.map((c) => [c.status.id, c.status]));
        const { eng, built, ms, threads } = await forExport(args.threadExtra ?? 0);
        const problems = built ? eng.chain.map((c) => c.status).filter((s) => s.error && !before.get(s.id)?.error).map((s) => ({ id: s.id, error: s.error! })) : [];
        return reply({ built, ms, problems, threads });
      }
      case "exportMesh": {
        const m = (await forExport(args.threadExtra ?? 0)).eng.exportMesh(args.ids, args.quality, args.holeComp ?? 0);
        return reply(m, transferables(m));
      }
      case "exportSTEP": {
        const blob = (await forExport()).eng.exportSTEP(args.items);
        return reply(await blob.arrayBuffer());
      }
      default: throw new Error("Unknown command " + cmd);
    }
  } catch (e: any) {
    (self as any).postMessage({ id, ok: false, error: errMsg(e) });
  }
};
