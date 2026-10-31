/// <reference lib="webworker" />
// Kernel worker: hosts OpenCascade (replicad) + the planegcs solver off the UI thread.
import opencascade from "replicad-opencascadejs";
import ocWasm from "replicad-opencascadejs/wasm?url";
import gcsWasm from "@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url";
import fontUrl from "../assets/fonts/Roboto-Bold.ttf?url";
import * as R from "replicad";
import { Engine, type BodyMesh } from "./engine";
import { initSolver } from "../core/solver";
import { setTextFont } from "./text";

const engine = new Engine();
let ready: Promise<void> | null = null;

function init() {
  if (!ready) {
    ready = (async () => {
      const oc = await (opencascade as any)({ locateFile: () => ocWasm });
      R.setOC(oc);
      await initSolver(gcsWasm);
      try { setTextFont(await R.loadFont(fontUrl, "default")); } catch (e) { console.warn("font load failed", e); }
    })();
  }
  return ready;
}

function transferables(bodies: BodyMesh[]): Transferable[] {
  const out: Transferable[] = [];
  for (const b of bodies) out.push(b.vertices.buffer, b.normals.buffer, b.triangles.buffer, b.faceGroups.buffer, b.edges.buffer, b.edgeGroups.buffer);
  return out;
}
function cloneBodies(bodies: BodyMesh[]): BodyMesh[] {
  // meshes are cached in the engine – send copies so the cache stays intact after transfer
  return bodies.map((b) => ({
    ...b, vertices: b.vertices.slice(), normals: b.normals.slice(), triangles: b.triangles.slice(),
    faceGroups: b.faceGroups.slice(), edges: b.edges.slice(), edgeGroups: b.edgeGroups.slice(),
  }));
}

self.onmessage = async (ev: MessageEvent) => {
  const { id, cmd, args } = ev.data;
  const reply = (result: any, transfer: Transferable[] = []) => (self as any).postMessage({ id, ok: true, result }, transfer);
  try {
    await init();
    switch (cmd) {
      case "init": return reply(true);
      case "evaluate": {
        const r = await engine.evaluate(args.doc);
        const bodies = cloneBodies(r.bodies);
        return reply({ ...r, bodies }, transferables(bodies));
      }
      case "faceInfo": return reply(engine.faceInfo(args.body, args.index));
      case "edgeInfo": return reply(engine.edgeInfo(args.body, args.index));
      case "project": return reply(engine.project(args.items, args.plane));
      case "properties": return reply(engine.properties(args.ids, args.density));
      case "measure": return reply(engine.measure(args.a, args.b));
      case "interference": return reply(engine.interference(args.ids));
      case "exportMesh": {
        const m = engine.exportMesh(args.ids, args.quality);
        return reply(m, transferables(m));
      }
      case "exportSTEP": {
        const blob = engine.exportSTEP(args.items);
        return reply(await blob.arrayBuffer());
      }
      default: throw new Error("Unknown command " + cmd);
    }
  } catch (e: any) {
    (self as any).postMessage({ id, ok: false, error: String(e?.message ?? e) });
  }
};
