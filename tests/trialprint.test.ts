// Test prints (src/kernel/trial.ts, trialrun.ts) and the prints that find out how a printer prints (gauge.ts): the right piece
// of the part, in the sizes asked for, standing on the bed, and no more plastic than it takes.
import { readFileSync } from "node:fs";
import opentype from "opentype.js";
import { box, build, check, cylinder, near, XY } from "./lib";
import { everyday } from "./everyday";
import { meshBody, nearestFace, threadedSolid } from "../src/kernel/engine";
import { setTextFont } from "../src/kernel/text";
import { trialPrint, trialSpot } from "../src/kernel/trialrun";
import { gauge } from "../src/kernel/gauge";
import { minorDiameter } from "../src/core/threads";
import { FIT_PEG, FIT_STEPS, HANG_ARMS, HANG_SPANS, THREAD_STEPS } from "../src/core/calibration";
{ const buf = readFileSync(new URL("../src/assets/fonts/Roboto-Bold.ttf", import.meta.url)); setTextFont(opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))); }

const PI = Math.PI, NONE = { holes: 0, side: 0, threads: 0 };
const cut = (dia: number, h: number, at: number[], id = "c", plane?: any) => ({ ...cylinder(id, dia, h, { op: "cut", targets: ["b"], at }), ...(plane ? { plane } : {}) });
const front = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] };
/** the part, and the spot tapped on it */
const tap = async (steps: any[], p: [number, number, number]) => { const t: any = await build(steps), s = t.shape("b"), f = nearestFace(s, p)!; return { t, spot: await trialSpot(t.eng, "b", s.faces.findIndex((x: any) => x.isSame(f)), p) }; };
const lowest = (m: { vertices: ArrayLike<number> }) => { let z = Infinity; for (let i = 2; i < m.vertices.length; i += 3) z = Math.min(z, m.vertices[i]); return z; };
const across = (q: { bbox: number[][] }) => q.bbox[1].map((x, i) => +(x - q.bbox[0][i]).toFixed(2));

{
  const { t, spot } = await tap([box("b", 40, 30, 5), cut(5, 9, [0, 0, -2])], [2.5, 0, 2]);
  check("a hole tapped is known as one, with its size", spot.what === "hole" && near(spot.dia!, 5, 1e-9));
  // (a wall round it of 0.4 r + 2.4, at least 3 and at most 5: 3.4 on a Ø5 hole)
  const one = await trialPrint(t.eng, "b", spot, [0], NONE), side = 5 + 2 * 3.4;
  check("…one test print of it is a little block with that hole", near(one.volume, (side * side - PI * 2.5 ** 2) * 5, 1e-6) && one.labels.length === 0, `${one.volume}`);
  check("…standing on the bed", Math.abs(one.mesh.bbox[0][2]) < 1e-6 && near(one.mesh.bbox[1][2], 5, 1e-4), JSON.stringify(one.mesh.bbox));
  const four = await trialPrint(t.eng, "b", spot, [0, 0.1, 0.2, 0.3], NONE);
  check("…four sizes side by side say what each is", four.labels.join(" ") === "5 5.1 5.2 5.3", four.labels.join(" "));
  const holes = meshHoles(four.mesh);
  check("…and are that wide", holes.length === 4 && holes.every((d, i) => Math.abs(d - (5 + i / 10)) < 0.02), holes.map((x) => x.toFixed(3)).join());
  const wide = await trialPrint(t.eng, "b", spot, [0], { holes: 0.2, side: 0.4, threads: 0 });
  check("what this printer is known to need goes on top, as in the export", near(wide.volume, (side * side - PI * 2.6 ** 2) * 5, 1e-4), String(wide.volume));
}
/** the holes of a flat plate from above: how wide each circle of corners is, left to right */
function meshHoles(m: { vertices: ArrayLike<number>; faceTypes: string[]; faceGroups: ArrayLike<number>; triangles: ArrayLike<number> }): number[] {
  const out: { x: number; d: number }[] = [];
  m.faceTypes.forEach((k, f) => {
    if (k !== "CYLINDRE") return; let lo = Infinity, hi = -Infinity;
    for (let t = m.faceGroups[2 * f]; t < m.faceGroups[2 * f] + m.faceGroups[2 * f + 1]; t++) for (let j = 0; j < 3; j++) { const x = m.vertices[3 * m.triangles[3 * t + j]]; lo = Math.min(lo, x); hi = Math.max(hi, x); }
    if (hi - lo > 4) out.push({ x: lo, d: hi - lo });
  });
  return out.sort((a, b) => a.x - b.x).map((o) => o.d);
}
{
  // a long hole: 10 mm of it at the end something goes in by; a hole on its side keeps lying on its side
  const { t, spot } = await tap([box("b", 40, 30, 30), cut(6, 40, [0, 0, -2])], [3, 0, 25]), q = await trialPrint(t.eng, "b", spot, [0], NONE);
  check("a hole 30 deep is tried on 10 mm of it", near(across(q.mesh)[2], 10, 1e-3), across(q.mesh).join("×"));
  const s = await tap([box("b", 20, 20, 30), cut(6, 40, [0, 15, -20], "c", front)], [3, 0, 15]), r = await trialPrint(s.t.eng, "b", s.spot, [0], { holes: 0, side: 0.4, threads: 0 }), plain = await trialPrint(s.t.eng, "b", s.spot, [0], NONE);
  check("a hole on its side is printed on its side, and gets what those need", near(plain.volume - r.volume, PI * (3.2 ** 2 - 3 ** 2) * 10, 0.01), `${plain.volume - r.volume}`);
}
{
  const { t, spot } = await tap([box("b", 40, 30, 5), cylinder("c", 10, 12, { op: "join", targets: ["b"], at: [0, 0, 5] })], [5, 0, 10]);
  const q = await trialPrint(t.eng, "b", spot, [-0.2, -0.1, 0], NONE);
  check("a post comes in thinner sizes, each piece on its own to fit things over", spot.what === "post" && q.labels.join(" ") === "9.8 9.9 10", q.labels.join(" "));
}
{
  // a clip, a boss: what belongs to the face that was tapped, not the whole part
  const boss = await tap(everyday["plate with a square boss"], [7, 0, 10]), size = boss.spot.hi.map((x, i) => x - boss.spot.lo[i]);
  check("a square boss is cut out with 3 mm of plate round it", boss.spot.what === "spot" && near(size[0], 14 + 6, 0.35) && near(size[1], 14 + 6, 0.35), size.map((x) => x.toFixed(2)).join("×"));
  const q = await trialPrint(boss.t.eng, "b", boss.spot, [0], NONE); check("…standing on the bed", Math.abs(q.mesh.bbox[0][2]) < 1e-6 && q.volume > 0);
}
{
  // threads: found by the step that cut them, tried with more room a side
  const spec = (label: string) => ({ standard: "ISO", label, major: "6", pitch: "1", clearance: "0.15" });
  const hole = (id: string, tapped: any, at: string[]) => ({ id, name: id, type: "hole", plane: { ...XY, origin: [0, 0, 12] }, points: [at], kind: "simple", fit: "exact", diameter: "5", depth: "10", through: true, flat: false, cbDiameter: "9", cbDepth: "3", csDiameter: "9", csAngle: "90", tapped: !!tapped, thread: tapped ?? spec("M6x1"), targets: ["b"] });
  const { t, spot } = await tap([box("b", 40, 30, 12), hole("h", spec("M8x1.25"), ["0", "0"])], [3.5, 0, 6]);
  check("a tapped hole is known by its thread", spot.what === "thread" && spot.thread === "h" && spot.threadName === "M8 × 1.25", `${spot.what} ${spot.thread} ${spot.threadName} ${t.problems}`);
  const q = await trialPrint(t.eng, "b", spot, [0, 0.2], NONE), a = await trialPrint(t.eng, "b", spot, [0], NONE), b = await trialPrint(t.eng, "b", spot, [0.2], NONE);
  check("…each size has 0.1 more room a side", q.labels.join(" ") === "+0 +.2" && a.volume - b.volume > 0.5 * PI * 7.4 * 0.1 * 10 && a.volume - b.volume < 1.5 * PI * 7.4 * 0.1 * 10, `${q.labels} ${a.volume - b.volume}`);
  const both = [box("b", 40, 30, 12), hole("h", spec("M6x1"), ["-10", "0"]), hole("g", null, ["10", "0"])], plain = await tap(both, [12.5, 0, 8]);
  check("a plain hole beside a tapped one is just a hole", plain.spot.what === "hole" && !plain.spot.thread, `${plain.spot.what}`);
}

// ---------------------------------------------------------------- the prints that find out how a printer prints
{
  const make = (k: any) => gauge(k, (major, pitch, len, off) => threadedSolid({ major, pitch, minor: minorDiameter(major, pitch) } as any, len, off) as any);
  for (const [kind, want] of [["fit", ["Holes", "Peg"]], ["thread", ["Nuts", "Bolt"]], ["hang", ["Overhangs", "Bridges"]]] as const) {
    const g = make(kind), grams = g.reduce((s, x) => s + x.shape.volume(), 0) / 1000 * 1.24, sound = g.every((x) => x.shape.isValid() && !x.shape.hasOpenShell() && Math.abs(lowest(meshBody("g", { shape: x.shape } as any, "normal", true))) < 1e-3);
    check(`the ${kind === "fit" ? "holes" : kind === "thread" ? "threads" : "overhangs"} print: ${want.join(" and ").toLowerCase()}, sound, on the bed, under 15 g`, sound && g.map((x) => x.name).join() === want.join() && grams < 15, `${g.map((x) => x.name)} ${grams.toFixed(1)} g ${sound}`);
  }
  const [holes, peg] = make("fit"), rounds = holes.shape.faces.filter((f) => f.geomType === "CYLINDRE").map((f) => ({ d: 2 * (f.surface() as any).radius, up: Math.abs((f.surface() as any).axis[2]) > 0.9 })).filter((r) => r.d > 3);
  const list = (up: boolean) => [...new Set(rounds.filter((r) => r.up === up).map((r) => r.d.toFixed(2)))].sort((a, b) => +a - +b).join(" "), want = FIT_STEPS.map((s) => (FIT_PEG + s).toFixed(2)).join(" ");
  check("…its holes go up from the peg's own size in tenths, upright and on their side alike", list(true) === want && list(false) === want, `${list(true)} | ${list(false)} | ${want}`);
  check("…and the peg is that size", peg.shape.faces.some((f) => f.geomType === "CYLINDRE" && near(2 * (f.surface() as any).radius, FIT_PEG, 1e-9)));
  const [fan, bridge] = make("hang"), leans = new Set(fan.shape.faces.filter((f) => f.geomType === "PLANE").map((f) => { const n = f.normalAt() as number[]; return n[2] < -0.05 && n[2] > -0.999 ? Math.round((Math.asin(-n[2]) * 180) / PI) : 0; }));
  check("the arms lean out by what's written on them", HANG_ARMS.every((a) => leans.has(a)), `${[...leans].join()} for ${HANG_ARMS.join()}`);
  const spans = bridge.shape.faces.filter((f) => f.geomType === "PLANE" && (f.normalAt() as number[])[2] < -0.999 && (f.center as number[])[2] > 1).map((f) => { const [lo, hi] = (f as any).boundingBox?.bounds ?? [[0], [0]]; return Math.round(hi[0] - lo[0]); });
  void spans; check("the bridges are as long as they say", HANG_SPANS.every((s) => bridge.shape.edges.some((e) => e.geomType === "LINE" && near(e.length, s, 1e-9))), HANG_SPANS.join());
  check("there's a step for each size a thread is tried in", THREAD_STEPS.length >= 3 && THREAD_STEPS[0] === 0);
}
