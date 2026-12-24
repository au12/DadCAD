// Hollows shut inside a part: made, written as STEP and read back, and read from files that list a hollow's skin among the outside's faces (as DadCAD's
// own did until v0.28). A hollow like a cone came back filled in, and two of them tip to tip half filled.
import { box, build, check, near, K, STD_PLANES } from "./lib";
await build([]);
const PI = Math.PI, prim = (id: string, shape: string, params: Record<string, number>, at: number[]) => ({ id, name: id, type: "primitive", shape, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])), plane: STD_PLANES.XY, offset: at.map(String), rotate: "0", centered: false, op: "cut", targets: ["b"] }) as any;
const block = box("b", 40, 30, 20), cases: [string, any[], number][] = [
  ["a ball", [block, prim("h", "sphere", { diameter: 12 }, [0, 0, 4])], 24000 - (4 / 3) * PI * 216],
  ["a cone", [block, prim("h", "cone", { diameter: 12, top: 0, height: 10 }, [0, 0, 5])], 24000 - (PI * 36 * 10) / 3],
  ["two cones tip to tip", [block, prim("h", "cone", { diameter: 12, top: 0, height: 8 }, [0, 0, 2]), prim("k", "cone", { diameter: 0, top: 12, height: 8 }, [0, 0, 10])], 24000 - (2 * PI * 36 * 8) / 3],
  ["two balls side by side", [block, prim("h", "sphere", { diameter: 8 }, [-10, 0, 6]), prim("k", "sphere", { diameter: 10 }, [8, 0, 5])], 24000 - (4 / 3) * PI * (64 + 125)],
];
/** the same file with every skin's faces in one shell */
function oneShell(text: string): string {
  const joined = text.replace(/\n(?!#|ENDSEC)/g, ""), of = new Map([...joined.matchAll(/^#(\d+)\s*=\s*([A-Z_]+)\s*\((.*)\)\s*;$/gm)].map((m) => [m[1], { kind: m[2], args: m[3] }]));
  let out = joined;
  for (const [id, e] of of) if (e.kind === "BREP_WITH_VOIDS") {
    const [outer, ...voids] = [...e.args.matchAll(/#(\d+)/g)].map((m) => m[1]), faces = [outer, ...voids.map((v) => [...of.get(v)!.args.matchAll(/#(\d+)/g)][0][1])].flatMap((s) => [...of.get(s)!.args.matchAll(/#(\d+)/g)].map((m) => `#${m[1]}`));
    out = out.replace(new RegExp(`^#${outer}\\s*=.*$`, "m"), `#${outer}=CLOSED_SHELL('',(${faces.join(",")}));`).replace(new RegExp(`^#${id}\\s*=.*$`, "m"), `#${id}=MANIFOLD_SOLID_BREP('',#${outer});`);
  }
  return out;
}
for (const [name, feats, want] of cases) {
  const t = await build(feats), s = t.shape("b")!, text = await K.exportStep([{ shape: s as any, name: "part" }]).text(), right = (q: any) => q.isValid() && q.solids().length === 1 && near(q.volume(), want, 1e-7) && q.faces.length === s.faces.length;
  check(`${name} inside a block`, !t.problems.length && near(s.volume(), want, 1e-7) && s.isValid(), `${s.volume()} for ${want} ${t.problems}`);
  const back: any = await K.importStep(new TextEncoder().encode(text)); check("…out as STEP, its hollows named as hollows, and back", right(back) && (K.name !== "wasmlib" || /BREP_WITH_VOIDS/.test(text)), `${back.volume()} for ${want}, ${back.solids().length} solids`);
  if (K.name === "wasmlib") { const old = oneShell(text), b: any = await K.importStep(new TextEncoder().encode(old)); check("…and from a file with every face in one shell", old !== text && right(b), `${b.volume()} for ${want}, ${b.solids().length} solids`); }
}
