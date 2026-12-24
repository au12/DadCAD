// The prints that find out how a printer prints (Settings → Printer → Calibrate, ui/calibrate.ts), each a few grams:
// - fit: a peg, and holes for it from its own size up in tenths, lying flat and on their side. Printed holes come out small,
//   by how much is the printer's own; the first hole the peg slides into says it.
// - thread: a bolt, and nuts with more and more room round it.
// - hang: arms that lean out further and further, and bridges longer and longer: the last clean one of each is what the Print
//   check goes by.
import type { Shape } from "./geom/api";
import { K } from "./geom";
import type { Vec3 } from "../core/types";
import { FIT_PEG, FIT_STEPS, HANG_ARMS, HANG_SPANS, THREAD_SIZE, THREAD_STEPS, type GaugeKind } from "../core/calibration";
import { textSolid } from "./text";

const box = (lo: Vec3, hi: Vec3) => K.boxBetween(lo, hi) as Shape, rod = (r: number, h: number, at: Vec3, way: Vec3 = [0, 0, 1]) => K.cylinder(r, h, at, way) as Shape;
/** letters lying on a flat top at `z` (`up`), or sunk into it */
const label = (t: string, size: number, x: number, y: number, z: number, up = 0) => textSolid({ text: t, size, spacing: 0, lineHeight: 1.2, align: "center" }, 0.8).parts.map((p) => p.translate([x, y, up ? z - 0.2 : z - 0.6]) as Shape);
const tenth = (s: number) => (s ? `.${Math.round(s * 10)}` : "0"), cutAll = (s: Shape, tools: Shape[]) => tools.reduce((a, b) => a.cut(b) as Shape, s), joinAll = (s: Shape, tools: Shape[]) => tools.reduce((a, b) => a.fuse(b) as Shape, s);
const rims = (s: Shape, on: (p: Vec3) => boolean) => s.edges.filter((e) => e.geomType === "CIRCLE" && on(e.pointAt(0) as Vec3) && on(e.pointAt(0.5) as Vec3));

/** how it's threaded is the engine's to say (engine.ts threadedSolid, which this would import in a circle) */
export type Threaded = (major: number, pitch: number, length: number, offset: number) => Shape;

export function gauge(kind: GaugeKind, threaded: Threaded): { name: string; shape: Shape }[] {
  return kind === "fit" ? fit() : kind === "thread" ? thread(threaded) : hang();
}

function fit() {
  const D = FIT_PEG, pitch = D + 4, W = pitch * FIT_STEPS.length + 2, T = 3.6, head = 6.5, row = D + 4.5, back = 4, at = (k: number) => 1 + pitch * (k + 0.5), y0 = head + row / 2, depth = head + row + back, z0 = T + 1.6 + (D + 0.5) / 2, tall = z0 + (D + 0.5) / 2 + 2.4;
  let plate = joinAll(box([0, 0, 0], [W, depth, T]), [box([0, depth - back, 0], [W, depth, tall])]);
  plate = cutAll(plate, FIT_STEPS.flatMap((s, k) => [rod((D + s) / 2, T + 2, [at(k), y0, -1]), rod((D + s) / 2, back + 2, [at(k), depth + 1, z0], [0, -1, 0]), ...label(tenth(s), 4, at(k), head / 2 + 0.3, T)]));
  // (the first layer squashes out a little: bevelled underneath, it doesn't close the holes up)
  plate = plate.chamfer(rims(plate, (p) => Math.abs(p[2]) < 1e-6), 0.4) as Shape;
  const g = D + 7, c: Vec3 = [W + 6 + g / 2, g / 2, 0];
  let peg = joinAll(box([c[0] - g / 2, 0, 0], [c[0] + g / 2, g, 4]), [rod(D / 2, 16, c)]);
  peg = peg.chamfer(rims(peg, (p) => Math.abs(p[2] - 16) < 1e-6), 0.8) as Shape;
  return [{ name: "Holes", shape: plate }, { name: "Peg", shape: peg }];
}

function thread(threaded: Threaded) {
  const { major, pitch, clearance } = THREAD_SIZE, step = major + 5.5, W = step * THREAD_STEPS.length + 2, side = major + 5.5, T = 6.5, head = 6.5, at = (k: number) => 1 + step * (k + 0.5), y = head + side / 2;
  let bar = joinAll(box([0, head - 0.5, 0], [W, head + side, T]), [box([0, 0, 0], [W, head, 1.6])]);
  bar = cutAll(bar, THREAD_STEPS.flatMap((s, k) => {
    const room = clearance + s / 2;
    return [threaded(major, pitch, T + 0.04, room).translate([at(k), y, -0.02]) as Shape, ...label(s ? `+.${Math.round(s * 10)}` : "0", 3.6, at(k), head / 2 - 0.1, 1.6)];
  }));
  // a bolt with a square head to turn it by, standing on it
  const g = major + 6, c: Vec3 = [W + 6 + g / 2, g / 2, 0], long = 12;
  const bolt = box([c[0] - g / 2, 0, 0], [c[0] + g / 2, g, 5]).fuse(threaded(major, pitch, long, -clearance).translate([c[0], c[1], 4.99]) as Shape) as Shape;
  return [{ name: "Nuts", shape: bar }, { name: "Bolt", shape: bolt }];
}

function hang() {
  const wide = 8, gap = 2.5, foot = 8.5, long = 14, t = 3, step = wide + gap;
  // arms leaning back over the bed from a foot, each further than the last
  let fan = box([0, 0, 0], [step * HANG_ARMS.length - gap, foot + 1, t]);
  fan = joinAll(fan, HANG_ARMS.map((deg, k) => {
    const a = (deg * Math.PI) / 180, s = Math.sin(a), c = Math.cos(a), P = (d: number, up: number): [number, number] => [foot + d * s - up * c, d * c + up * s];
    // (drawn seen from the side, pushed across: the side view's "up" is Z)
    const pen = [P(0, 0), P(long, 0), P(long, t), P(0, t)], face = K.pen(pen[0]).lineTo(pen[1]).lineTo(pen[2]).lineTo(pen[3]).close();
    return face.extrude({ origin: [k * step, 0, 0], xDir: [0, 1, 0], normal: [1, 0, 0] } as any, wide) as Shape;
  }));
  fan = cutAll(fan, HANG_ARMS.flatMap((deg, k) => label(String(deg), 4, k * step + wide / 2, foot / 2 - 0.8, t)));
  const post = 5, deck = 1.6, high = 6, y0 = -wide - 6, L = HANG_SPANS.reduce((x, s) => x + s, post * (HANG_SPANS.length + 1));
  let x = 0; const under: Shape[] = [], names: Shape[] = [];
  for (const s of HANG_SPANS) { under.push(box([x + post, y0 - 1, -1], [x + post + s, y0 + wide + 1, high])); names.push(...label(String(s), 4, x + post + s / 2, y0 + wide / 2, high + deck, 1)); x += post + s; }
  const bridge = joinAll(cutAll(box([0, y0, 0], [L, y0 + wide, high + deck]), under), names);
  return [{ name: "Overhangs", shape: fan }, { name: "Bridges", shape: bridge }];
}
