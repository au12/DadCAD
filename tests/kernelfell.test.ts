// @wasmlib
// If the kernel itself stops inside a call (a WebAssembly trap), what's in its memory can't be trusted from then on:
// everything after it is refused, it's started afresh, and the step that stopped it is left out, with a message on it.
// (Until v0.28 a trap inside something that was only being tried was swallowed, and the kernel carried on in damaged
// memory: an import could then come out wrong, or stop, many files later.)
import { box, check, cylinder, near, withWasmlib, K } from "./lib";
import { newDoc } from "../src/core/types";
import { Engine, forgetImports } from "../src/kernel/engine";
import { kernelFell, restartWasmlib, wasmlibModule } from "../src/kernel/geom/wasmlib";

const BAD = 0xfffffff0;   // (no such address: reading it is a trap)
const doc = (d: number) => {
  const x = newDoc("fell");
  x.features.push(box("b", 20, 20, 10) as any, cylinder("h", d, 30, { op: "cut", targets: ["b"], at: [0, 0, -5] }) as any,
    { id: "r", name: "r", type: "fillet", edges: [{ body: "b", p: [10, 0, 10] }], radius: "2" } as any);
  return x;
};
const vol = (e: Engine) => e.state.get("b")!.shape.volume();
const round = (4 - Math.PI) * 20, hole = (d: number) => (Math.PI / 4) * d * d * 10;

await withWasmlib(async () => {
  const quiet = console.error; console.error = () => {};
  try {
    const eng = new Engine(); await eng.evaluate(doc(6));
    const right = vol(eng), old = eng.state.get("b")!.shape;
    check("kernel falling over: sound to begin with", kernelFell() === null && near(right, 4000 - hole(6) - round, 1e-4), `${right} vs ${4000 - hole(6) - round}`);

    let why = ""; try { (wasmlibModule() as any).brepFaces(BAD); } catch (e: any) { why = e.message; }
    check("kernel falling over: noticed, and it says where", /brepFaces/.test(kernelFell() ?? "") && /brepFaces/.test(why), `${kernelFell()} | ${why}`);
    let refused = 0; for (const f of [() => K.box(1, 1, 1), () => old.clone().translate([1, 0, 0]), () => K.sphere(2)]) try { f(); } catch { refused++; }
    check("kernel falling over: nothing is built on it after that", refused === 3, `${refused} of 3 refused`);

    await restartWasmlib(); forgetImports();
    let gone = ""; try { old.clone().translate([1, 0, 0]); } catch (e: any) { gone = e.message; }
    check("kernel falling over: started again, it works", kernelFell() === null && near(K.box(2, 3, 4).volume(), 24, 1e-6));
    check("kernel falling over: shapes from before aren't used", /started again/.test(gone), gone);
    const e2 = new Engine(); await e2.evaluate(doc(6));
    check("kernel falling over: the part is built the same again", near(vol(e2), right, 1e-9), `${vol(e2)} vs ${right}`);

    // a step that stops it: the build ends there and then, and the next one leaves that step out, saying so
    const W = wasmlibModule() as any;
    W.SmApiBooleanDifference = () => W.brepFaces(BAD);
    let stopped = ""; try { await new Engine().evaluate(doc(7)); } catch (e: any) { stopped = e.constructor.name; }
    check("kernel falling over: a step that stops it ends the build", stopped === "KernelStopped" && !!kernelFell(), stopped);
    await restartWasmlib(); forgetImports();
    const e4 = new Engine(), r = await e4.evaluate(doc(7));
    check("kernel falling over: that step is then left out, and says so", /shape engine stop/.test(r.status[1].error ?? "") && !r.status[0].error && !r.status[2].error && near(vol(e4), 4000 - round, 1e-4), `${JSON.stringify(r.status.map((s) => s.error))} ${vol(e4)}`);
    const e5 = new Engine(), r5 = await e5.evaluate(doc(7.5));
    check("kernel falling over: until it's changed", !r5.status.some((s) => s.error) && near(vol(e5), 4000 - hole(7.5) - round, 1e-4), `${vol(e5)} vs ${4000 - hole(7.5) - round}`);

    // …and one that never came to an end, stopped by hand (the page throws the worker away: client.ts `stop`)
    const begun: string[] = [], e6 = new Engine(); e6.onStep = (id) => begun.push(id);
    const r6 = await e6.evaluate(doc(6.5), { leaveOut: { h: "slow" } });
    check("a step stopped by hand is left out, and says so; the rest is built", /taking too long/.test(r6.status[1].error ?? "") && !r6.status[0].error && !r6.status[2].error && near(vol(e6), 4000 - round, 1e-4), `${JSON.stringify(r6.status.map((s) => s.error))} ${vol(e6)}`);
    check("which step is being built, or drawn, is told as each begins", begun.join() === "b,h,r,r", begun.join());
    const e7 = new Engine(), r7 = await e7.evaluate(doc(6.5)), r8 = await e7.evaluate(doc(6.6));
    check("…it stays out as it was, and is tried again once it's changed", /taking too long/.test(r7.status[1].error ?? "") && !r8.status.some((s) => s.error) && near(vol(e7), 4000 - hole(6.6) - round, 1e-4), JSON.stringify(r8.status.map((s) => s.error)));

    // …and one the page went down on (wentdown.ts), and what's kept between visits. A slow step after one that was left out was kept as if nothing were
    // missing: the next visit, with the hole in again, the round came back from the store without it, and nothing was said (v0.28 to v0.30.0)
    const kept = new Map<string, any>(), store: any = { get: async (k: string) => kept.get(k) ?? null, put: async (k: string, s: any) => { kept.set(k, structuredClone(s)); } }, from = Engine.keepFrom; Engine.keepFrom = 0;
    try {
      const one = new Engine("full", store), r1 = await one.evaluate(doc(5), { leaveOut: { h: "heavy" } }); await one.flushSaves();
      check("a step the page went down on is left out, and says so", /DadCAD went down/.test(r1.status[1].error ?? "") && r1.status[1].out === true && !r1.status[0].out && !r1.status[2].error && near(vol(one), 4000 - round, 1e-4), JSON.stringify(r1.status));
      const n = kept.size, two = new Engine("full", store), r2 = await two.evaluate(doc(5), { again: "h" }); await two.flushSaves();
      check("tried again, it's in, and so it is in what comes after it", n >= 2 && !r2.status.some((s) => s.error) && near(vol(two), 4000 - hole(5) - round, 1e-4), `${vol(two)} vs ${4000 - hole(5) - round}, ${n} kept`);
      const three = new Engine("full", store), built: string[] = []; three.onStep = (id) => built.push(id); const r3 = await three.evaluate(doc(5));
      check("the visit after that, the whole part comes from what was kept", !r3.status.some((s) => s.error) && near(vol(three), 4000 - hole(5) - round, 1e-4) && built.join() === "r", `${vol(three)} ${built}`);
      const four = new Engine("full", store), r4 = await four.evaluate(doc(5), { leaveOut: { h: "heavy" } });
      check("left out, it stays out although it was kept", r4.status[1].out === true && near(vol(four), 4000 - round, 1e-4), `${vol(four)}`);
      const again = await two.evaluate(doc(5)), r5b = await two.evaluate(doc(5), { again: "h" });
      check("left out in the same visit, and tried again there", again.status[1].out === true && !r5b.status.some((s) => s.error) && near(vol(two), 4000 - hole(5) - round, 1e-4), `${JSON.stringify(again.status.map((s) => s.out))} ${vol(two)}`);
    } finally { Engine.keepFrom = from; }
  } finally { console.error = quiet; if (kernelFell()) await restartWasmlib(); }
});
