// What people do to a part once it has a thread in it: cut it, cut it in two, push a face, drill it, round it. A thread's flank
// is one long winding surface, and until v0.28 a cut along it came back "sound" at −14,242 mm³, a rod cut in two weighed
// 2.2 million each half, and pushing a tapped plate's top down took over three minutes to be refused. Sizes are held to one
// another (two halves are the whole, 26 of 30 mm is 26/30 of it) and to the triangles drawn on screen.
import { box, build, check, cylinder, K, near } from "./lib";
import { meshVolume } from "../src/kernel/verify";
import { wasmlibModule } from "../src/kernel/geom/wasmlib";

if (K.name === "wasmlib") {
  const M = (d: string, p: string) => ({ standard: "ISO", label: `M${d}x${p}`, major: d, pitch: p, clearance: "0.1" });
  const top = (z: number): any => ({ origin: [0, 0, z], normal: [0, 0, 1], xDir: [1, 0, 0] });
  const tapped = [box("b", 40, 30, 12), { id: "h", name: "h", type: "hole", points: [["0", "0"]], kind: "simple", fit: "exact", diameter: "8.5", depth: "60", through: true, tapped: true, thread: M("10", "1.5"), targets: ["b"], plane: top(12) }];
  const rod = [cylinder("b", 10, 30), { id: "t", name: "t", type: "thread", face: { body: "b", p: [5, 0, 15] }, spec: M("10", "1.5"), full: true, length: "30", offset: "0", chamfer: false }];
  const push = (d: string, p: number[], o: any = { along: true }) => ({ id: "p", name: "p", type: "pressPull", faces: [{ body: "b", p }], distance: d, ...o }), half = (plane: string, offset = "0") => ({ id: "s", name: "s", type: "split", body: "b", plane, offset });
  /** the bodies' sizes, each held to its own drawn triangles too (`off`: how far a coarse view of a thread may be out) */
  const sizes = async (fs: any[], ids = ["b"], off = 0.012) => {
    const t = await build(fs), v = ids.map((id) => t.volume(id)), said = t.problems.join("; "); let ok = !said, why = said;
    ids.forEach((id, i) => { const s = t.shape(id), m = t.r.bodies.filter((b: any) => b.id === id).reduce((a: number, b: any) => a + meshVolume(b), 0); if (!s || !s.isValid() || s.hasOpenShell()) { ok = false; why += ` ${id} isn't sound`; } if (Math.abs(m - v[i]) > off * v[i]) { ok = false; why += ` ${id} is ${v[i].toFixed(1)} and drawn ${m.toFixed(1)}`; } });
    return { v, ok, why, t };
  };
  const is = (name: string, r: { v: number[]; ok: boolean; why: string }, want: number, tol = 1e-6) => { const sum = r.v.reduce((a, b) => a + b, 0); check(name, r.ok && near(sum, want, tol), `${r.why} ${r.v.map((x) => x.toFixed(4)).join(" + ")} for ${want.toFixed(4)}`); };

  console.log("a plate with a tapped hole through it");
  const p0 = await sizes(tapped), V = p0.v[0]; is("on its own", p0, 13583.692, 1e-5);
  is("its top pulled up 3", await sizes([...tapped, push("3", [15, 10, 12])]), (V * 15) / 12, 2e-5);
  is("its top pushed down 3", await sizes([...tapped, push("-3", [15, 10, 12])]), (V * 9) / 12, 2e-5);
  is("cut in two through the hole", await sizes([...tapped, half("YZ")], ["b", "s"]), V);
  { const r = await sizes([...tapped, half("YZ")], ["b", "s"]); check("the two of a size", near(r.v[0], r.v[1], 1e-5), r.v.join(" ")); }
  is("cut in two across it", await sizes([...tapped, half("XY", "6.3")], ["b", "s"]), V);
  { // a slot across it, and what the slot took
    const slot = box("c", 60, 3, 4, { op: "cut", targets: ["b"], at: [0, 0, 8] }), a = await sizes([...tapped, slot]), b = await sizes([...tapped, { ...slot, op: "intersect" }]); is("a slot across the thread and what it took", { v: [...a.v, ...b.v], ok: a.ok && b.ok, why: a.why + b.why }, V); }
  { // rounding every edge leaves the two on the thread's mouth, and says so
    const { t, v } = await sizes([...tapped, { id: "f", name: "f", type: "fillet", edges: [], faces: [], bodies: ["b"], radius: "2" }]), said = t.r.status.map((s: any) => s.warning ?? "").join(" "); check("every edge rounded, the thread's mouth left", /Skipped 2 edges/.test(said) && near(v[0], 13312.816, 1e-5), `${v[0]} ${said}`); }

  console.log("a threaded rod");
  const r0 = await sizes(rod), R = r0.v[0]; is("on its own", r0, 1869.496, 1e-5);
  is("hollow", await sizes([...rod, cylinder("h", 5, 40, { op: "cut", targets: ["b"], at: [0, 0, -5] })]), R - Math.PI * 6.25 * 30);
  is("its end pushed in 4: shorter, nothing left standing", await sizes([...rod, push("-4", [0, 0, 30])]), (R * 26) / 30, 2e-5);
  { const flat = box("c", 20, 20, 40, { op: "cut", targets: ["b"], at: [13.5, 0, -5] }), a = await sizes([...rod, flat]), b = await sizes([...rod, { ...flat, op: "intersect" }], ["b"], 0.03); is("a flat along it and what came off", { v: [...a.v, ...b.v], ok: a.ok && b.ok, why: a.why + b.why }, R); check("the flat's side alone", near(a.v[0], 1758.354, 1e-5), String(a.v[0])); }
  { const r = await sizes([...rod, half("XZ")], ["b", "s"]); is("in two lengthwise", r, R, 1e-5); check("each half of it", near(r.v[0], R / 2, 1e-5) && near(r.v[1], R / 2, 1e-5), r.v.join(" ")); }

  console.log("a face half a thread runs along");
  const along: any = { origin: [-25, 0, 12], normal: [1, 0, 0], xDir: [0, 1, 0] };
  const channel = [box("b", 40, 20, 12), { ...cylinder("r", 10, 50), plane: along }, { id: "t", name: "t", type: "thread", face: { body: "r", p: [0, 0, 17] }, spec: M("10", "1.5"), full: true, length: "50", offset: "0", chamfer: false }, { id: "c", name: "c", type: "combine", op: "cut", target: "b", tools: ["r"], keepTools: false }];
  const c0 = await sizes(channel), C = c0.v[0], s = c0.t.shape("b")! as any; is("cut into a block's top", c0, 8354.463, 1e-5);
  check("each of its pieces keeps the bit of thread it's on, not the whole", s.serialize().length < 12e6, `${(s.serialize().length / 1e6).toFixed(1)} MB`);
  check("and nothing big is kept beside it", (wasmlibModule() as any).dropCaches(s.p, 1e6) === 0);
  { const r = await sizes([...channel, push("2", [0, -9, 12])]), side = s.faces.filter((f: any) => f.geomType === "PLANE" && Math.abs(f.center[2] - 12) < 1e-6 && f.center[1] < 0).reduce((a: number, f: any) => a + f.area(), 0); is("one side of its top pulled up 2", r, C + 2 * side, 1e-5); }

  console.log("pushed in, a face takes its leaning sides along");
  const cone = { id: "b", name: "b", type: "primitive", shape: "cone", params: { diameter: "20", top: "8", height: "15" }, plane: top(0), offset: ["0", "0", "0"], rotate: "0", centered: false, op: "new", targets: [] };
  is("a cone comes down to a wider top", await sizes([cone, push("-5", [0, 0, 15])]), (Math.PI * 10 * (100 + 10 * 6 + 36)) / 3);
  // (as parts made before v0.28 were: cut straight in, leaving a rim, so they still come out as they did)
  is("and an older step still cuts straight in", await sizes([cone, push("-5", [0, 0, 15], {})]), (Math.PI * 15 * (100 + 10 * 4 + 16)) / 3 - Math.PI * 16 * 5);
}
