// @wasmlib
// The kernel's memory is given back after every request (the engine's worker does this: `track` and `tidy` in the
// kernel's interface), and results kept for undo are dropped past a weight. Whatever is edited, undone and asked in
// between, the part has to come out exactly as a fresh engine builds it: nothing still wanted may have been freed.
import { box, check, cylinder, near, withWasmlib, K } from "./lib";
import { newDoc } from "../src/core/types";
import { Engine, importsHeld } from "../src/kernel/engine";
import { within } from "../src/kernel/geom";
import { meshVolume } from "../src/kernel/verify";

const P = (o: any) => ({ id: "p", name: "p", type: "pattern", bodies: ["b"], kind: "linear", dir: "X", count: "3", spacing: "70", count2: "1", spacing2: "0", dir2: "none", axis: "Z", center: ["0", "0", "0"], angle: "360", join: false, ...o });
const thr = { id: "th", name: "th", type: "thread", face: { body: "k", p: [5, 0, 10] }, spec: { standard: "ISO", label: "M10x1.5", clearance: "0.1" }, full: true, length: "6", offset: "0", chamfer: false };
/** parts of the steps that hold on to more than a shape: sizes `a` and `b` are changed at random */
const docs: Record<string, (a: number, b: number) => any[]> = {
  enclosure: (a, b) => [box("b", 50 + a, 40, 20), { id: "f", name: "f", type: "fillet", edges: [], faces: [], bodies: ["b"], radius: String(1 + b) }, { id: "s", name: "s", type: "shell", body: "b", faces: [{ body: "b", p: [0, 0, 20] }], thickness: "1.2" }, cylinder("h", 5, 40, { op: "cut", targets: ["b"], at: [10, 0, -5] })],
  "two bodies and a repeat": (a, b) => [box("b", 20 + a, 20, 10), cylinder("c", 8, 30, { at: [0, 0, 0] }), { id: "cb", name: "cb", type: "combine", target: "b", tools: ["c"], op: "cut", keepTools: true }, P({ count: String(2 + b) }), { id: "m", name: "m", type: "mirror", bodies: ["c"], plane: "XZ", offset: "30", join: false }],
  "a screw": (a, b) => [cylinder("k", 10, 20 + a), thr, box("hd", 16, 16, 6 + b, { op: "join", targets: ["k"], at: [0, 0, -5] })],
};

await withWasmlib(async () => {
  let k = 7; const rnd = (n: number) => { k = (k * 16807) % 2147483647; return k % n; };
  const was = Engine.recentFaces;
  K.track?.(true);
  try {
    for (const detail of ["full", "preview"] as const) for (const [name, make] of Object.entries(docs)) {
      Engine.recentFaces = 150;   // (so that results are let go all the time)
      const right = new Map<string, { v: number; mesh: number }>(), eng = new Engine(detail); let bad = "";
      const doc = (a: number, b: number) => { const d = newDoc("tidy"); d.features.push(...make(a, b)); return d; };
      // (a thread's volume takes the kernel seconds: its triangles tell as much)
      const weight = (e: Engine) => (name === "a screw" ? 0 : [...e.state.values()].reduce((s, x) => s + x.shape.volume(), 0));
      for (let i = 0; i < (name === "a screw" ? 6 : 14) && !bad; i++) {
        const a = rnd(2), b = rnd(3), key = `${a},${b}`;
        if (!right.has(key)) { const e = new Engine(detail), r = await e.evaluate(doc(a, b)); right.set(key, { v: weight(e), mesh: r.bodies.reduce((s, m) => s + meshVolume(m), 0) }); }
        const r = await eng.evaluate(doc(a, b)), want = right.get(key)!, v = weight(eng), mesh = r.bodies.reduce((s, m) => s + meshVolume(m), 0);
        if (r.status.some((s) => s.error)) bad = `${i}: ${r.status.map((s) => s.error).filter(Boolean)}`;
        else if (!near(v, want.v, 1e-9) || !near(mesh, want.mesh, 1e-9)) bad = `${i}: ${v} (${mesh}), should be ${want.v} (${want.mesh})`;
        // things asked of the part in between, as the app does
        const [id] = [...eng.state.keys()];
        try { eng.faceInfo(id, 0); eng.edgeInfo(id, 0); eng.solidCheck([id]); eng.measure({ kind: "body", body: id } as any, { kind: "point", p: [0, 0, 100] } as any); if (i % 5 === 4) eng.exportMesh([id], "draft"); } catch (e: any) { bad ||= `${i}: asked, ${e.message}`; }
        K.tidy?.((function* () { yield* eng.holds(); yield* importsHeld(); })());
      }
      check(`tidying up after every request: ${name} (${detail}) comes out the same every time`, !bad, bad);
    }
    // what isn't wanted is gone, and what is is still there
    const freed = (x: any) => { try { x.clone().translate([1, 0, 0]); return x.isNull || !x.faces.length; } catch { return true; } };
    const a = K.box(1, 2, 3), b = K.box(4, 5, 6), c = b.clone(); K.tidy?.([c]);
    check("tidying up: a shape nobody wants is freed, one still wanted isn't, nor its double", freed(a) && near(c.clone().translate([1, 0, 0]).volume(), 120, 1e-9));
    // …and with something tried: what was made on the way goes when it ends, but for what it gives back
    {
      const made: any[] = [], make = (n: number) => { const x = K.box(n, n, n); made.push(x); return x; };
      const kept = within(() => { make(1); const x = within(() => { make(2); return make(3); }, (r) => [r]); make(4); return x; }, (r) => [r]);
      check("trying something: only what it gives back is left, through a try inside a try", made.map(freed).join() === "true,true,false,true" && near(kept.volume(), 27, 1e-9), made.map(freed).join());
      const face = within(() => { const x = make(5); return x.faces[0]; }, (f) => [f]);
      check("trying something: a face keeps the part it's of", !freed(made[4]) && near(face.area(), 25, 1e-9));
      made.length = 0; let said = ""; try { within(() => { make(1); throw new Error("no"); }); } catch (e: any) { said = e.message; }
      check("trying something: when it fails, all it made is gone, and the failure is passed on", said === "no" && freed(made[0]), said);
      made.length = 0; const later = await within(async () => { make(1); await Promise.resolve(); make(2); return make(3); }, (r) => [r]);
      check("trying something that takes its time: the same", made.map(freed).join() === "true,true,false" && near(later.volume(), 27, 1e-9), made.map(freed).join());
    }
  } finally { Engine.recentFaces = was; K.track?.(false); }
});
