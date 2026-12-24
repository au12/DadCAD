// Fillet and Chamfer on every edge of everyday parts, on every two edges that meet, and on all of a part's edges at once:
// at an ordinary size all of them come off, and at sizes where there's nearly nothing left (or nothing at all) between two
// rounds, the answer is a sound part or a refusal. Until v0.28 sixteen of the pairs were refused, and the awkward sizes
// stopped the kernel: it read edges, faces and loops that it had already thrown away (WASMLib's smlib/README.md, "memory").
import { build, check, withWasmlib } from "./lib";
import { everyday } from "./everyday";
import { blend, careful } from "../src/kernel/blend";
import { meshVolume } from "../src/kernel/verify";
import { kernelFell, wasmlibModule } from "../src/kernel/geom/wasmlib";

await withWasmlib(async () => {
  const W = wasmlibModule() as any, meet = (a: any, b: any) => [a.startPoint, a.endPoint].some((p) => [b.startPoint, b.endPoint].some((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-5));
  /** a part, and its edges that aren't smooth */
  const ready = async (name: string) => {
    const s = (await build(everyday[name])).shape("b") as any;
    return { s, edges: s.edges.filter((e: any) => { if (e.degenerated) return false; const a = W.edgeAngles(e.ep, [0.5]); return a.length > 0 && Math.abs(a[0] - Math.PI) > 0.02; }) as any[] };
  };

  // ---- 1 mm on everything
  let asked = 0, most = 0; const refused: string[] = [];
  for (const name of Object.keys(everyday)) {
    const { s, edges } = await ready(name), sets = [...edges.map((e) => [e]), ...edges.flatMap((e, i) => edges.slice(i + 1).filter((f) => meet(e, f)).map((f) => [e, f])), edges];
    for (const type of ["fillet", "chamfer"] as const) for (const set of sets) {
      asked++; careful.most = 0;
      if (!blend(s, set, type, 1)) refused.push(`${name}: a 1 mm ${type} on ${set.length} edges`);
      most = Math.max(most, careful.most);
    }
  }
  check(`a 1 mm round and bevel on every edge, every two that meet, and all at once (${asked})`, !refused.length, refused.slice(0, 5).join("; "));
  check("and none of them took much finding", most <= careful.worth / 8, `${most} of the ${careful.worth} it's worth`);

  // ---- rounds with a hundredth of a millimetre and less between them: the strips left are taken for part of the ball next
  // to them no longer (a T came out up to 3% light, called sound). The volumes are OpenCascade's, which has these right.
  for (const [r, want] of [[2.4, 9284.257], [2.49, 9249.83], [2.499, 9246.325], [2.4999, 9245.973]]) {
    const { s, edges } = await ready("T"), q = blend(s, edges, "fillet", r), v = q?.shape.volume() ?? 0;
    check(`a T with every edge rounded ${r} mm`, !!q && q.size === r && Math.abs(v - want) < 2e-3, `${v.toFixed(3)}, should be ${want}`);
  }
  // …and two rounds as deep as the plate they're on, against the volume worked out by hand
  {
    const { s, edges } = await ready("L-bracket"), at = (p: number[]) => edges.find((e) => { const m = e.pointAt(0.5); return Math.hypot(p[0] - m[0], p[1] - m[1], p[2] - m[2]) < 0.01; })!;
    const q = blend(s, [at([20, 15, 2.5]), at([0, 15, 0])], "fillet", 5), C = 1 - Math.PI / 4, want = 9750 - C * 25 * 40 - C * 25 * 5 + (250 - 10 * 25 * Math.PI / 4 - 125 / 3), v = q?.shape.volume() ?? 0;
    check("two rounds that meet, as deep as the plate", !!q && Math.abs(v - want) < 0.02, `${v.toFixed(3)}, should be ${want.toFixed(3)}`);
    const boss = await ready("plate with a square boss"), b = (p: number[]) => boss.edges.find((e) => { const m = e.pointAt(0.5); return Math.hypot(p[0] - m[0], p[1] - m[1], p[2] - m[2]) < 0.01; })!;
    check("a big bevel round the foot of a boss and one up its corner", !!blend(boss.s, [b([-7, 0, 5]), b([-7, -7, 11])], "chamfer", 4.5));
  }

  // ---- where there's next to nothing left, or nothing
  const awkward: [string, "fillet" | "chamfer", number, number[][]?][] = [
    ["T", "fillet", 2.5], ["T", "fillet", 4.9999], ["L-bracket", "fillet", 4.9999], ["hook", "fillet", 4.9999], ["hook", "chamfer", 5.0001],
    ["box with a pocket", "fillet", 5], ["box with a slot", "fillet", 5.0001], ["step", "fillet", 5.0001], ["box with a corner cut", "fillet", 5.0001],
    ["plate with a round boss", "fillet", 8, [[0, 15, 5]]], ["box with a slot", "fillet", 10, [[0, -15, 10], [-5, 0, 10]]], ["step", "fillet", 10.0001, [[0, 0, 10], [0, 15, 15]]],
  ];
  for (const [name, type, size, at] of awkward) {
    const { s, edges } = await ready(name), set = !at ? edges : edges.filter((e) => { const m = e.pointAt(0.5); return at.some((p) => Math.hypot(p[0] - m[0], p[1] - m[1], p[2] - m[2]) < 0.01); });
    let said = ""; try {
      const r = blend(s, set, type, size) as any;
      if (r) { const v = r.shape.volume(), m = meshVolume(r.shape.mesh({ tolerance: 0.01, angularTolerance: 0.1 })); if (!r.shape.isValid() || Math.abs(v - m) > 2e-3 * v) said = `${v.toFixed(2)} by the kernel, ${m.toFixed(2)} by its triangles${r.shape.isValid() ? "" : ", with gaps in it"}`; }
    } catch (e: any) { said = String(e.message).slice(0, 90); }
    check(`${name}, ${type} ${size} mm on ${at ? at.length : "every"} edge${at?.length === 1 ? "" : "s"}: sound or refused, and the kernel's still up`, set.length === (at?.length ?? edges.length) && !said && kernelFell() === null, said || `${set.length} edges`);
  }
});
