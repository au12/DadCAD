// Tool icons drawn here override the ones of the same name in icons3d.ts (see icons.ts): the detailed mechanical
// and printing pictures (gear, knurl, hinge, Raspberry Pi board, nozzle, supports). They are busier than the plain
// solids, so their hairline edges are drawn finer (fine()).
import { Ic, FZ, FY, FX, rrect, arc3, helix, D2R } from "./icons3d";
import type { V2, V3 } from "./icons3d";

export const I: Record<string, () => Ic> = {};

/** the ink a busy picture is drawn with: every hairline edge thinner, so the detail reads instead of drowning */
function fine(b: Ic, w = 0.6) {
  for (const it of b.items) if ((it.k === "p" || it.k === "dot") && /(^| )e( |$)/.test(it.cls) && !/stroke-width/.test(it.attrs)) it.attrs += ` style="stroke-width:${w}"`;
  return b;
}

/** a helical gear: the tooth outline twisted a little from bottom to top, a raised hub with a bore */
I.gear = () => {
  const b = new Ic(), n = 16, ro = 9.2, ri = 7.7, H = 5.2, twist = 13 * D2R, T = (Math.PI * 2) / n;
  const ring = (rot: number): V2[] => {
    const pts: V2[] = [];
    for (let k = 0; k < n; k++) {
      const a = k * T + rot;
      for (const [rr, f] of [[ri, 0], [ro, 0.19], [ro, 0.31], [ri, 0.5]] as [number, number][]) pts.push([rr * Math.cos(a + f * T), rr * Math.sin(a + f * T)]);
    }
    return pts;
  };
  b.prism(FZ(), ring(0), ring(twist), 0, H, { holes: [{ c: [0, 0], r: 2 }] });
  b.cyl(FZ(), 0, 0, 3.4, H, H + 1.1, { holes: [{ c: [0, 0], r: 2 }] });
  return fine(b, 0.5);
};

/** a knob with a diamond knurl round its side: two sets of helices crossing, a chamfered plain top */
I.knurl = () => {
  const b = new Ic(), r = 6.4, h = 9;
  b.cyl(FZ(), 0, 0, r, 0, h);
  b.frustum(FZ(), 0, 0, r, r - 0.9, h, h + 0.9);
  const pitch = 2.3, rise = 22;
  for (let k = -16; k < 16; k++) {
    for (const seg of helix(r + 0.03, k * pitch, rise, -45, 135, 0.3, h - 0.3, 40)) b.line("e", seg, ' style="stroke-width:.42" opacity=".85"');
    for (const seg of helix(r + 0.03, k * pitch, -rise, -45, 135, 0.3, h - 0.3, 40)) b.line("e", seg, ' style="stroke-width:.42" opacity=".85"');
  }
  return fine(b, 0.7);
};

/** a butt hinge lying open: two leaves with countersunk screw holes, the knuckles alternating along a pin */
I.hinge = () => {
  const b = new Ic(), L = 14, t = 1.1, R = 1.9, cz = 1.1;
  const at2 = (x: number) => [{ c: [x, 3.4] as V2, r: 0.9 }, { c: [x, L - 3.4] as V2, r: 0.9 }];
  const sink = (x: number) => { for (const y of [3.4, L - 3.4]) b.line("e", arc3(FZ(), x, y, 1.6, t, 0, 360, 28), ' style="stroke-width:.45"'); };
  b.prism(FZ(), rrect(-8, 0, -0.8, L, 1, 3), null, 0, t, { holes: at2(-4.6) });
  sink(-4.6);
  b.prism(FZ(), rrect(0.8, 0, 8, L, 1, 3), null, 0, t, { holes: at2(4.6) });
  sink(4.6);
  const n = 5, gap = 0.4, w = (L - gap * (n - 1)) / n;
  for (let k = 0; k < n; k++) b.cyl(FY(), cz, 0, R, k * (w + gap), k * (w + gap) + w);
  b.cyl(FY(), cz, 0, 0.75, L, L + 0.8, { shift: 2 });
  return fine(b);
};

/** a Raspberry Pi-style board: the PCB with its four mounting holes, the 40-pin header along the long edge, the
 *  USB and Ethernet blocks at the short edge, the processor in the middle */
I.libBoard = () => {
  const b = new Ic(), W = 18, D = 12, T = 0.9;
  const holes = [[1.5, 1.5], [1.5, D - 1.5], [W - 5.6, 1.5], [W - 5.6, D - 1.5]].map(([x, y]) => ({ c: [x, y] as V2, r: 0.7 }));
  b.prism(FZ(), rrect(0, 0, W, D, 1.1, 3), null, 0, T, { holes, shift: 1 });
  // the processor and the memory
  b.box(4.4, 3.4, T, 8.6, 7.6, T + 0.7, { shift: 2 });
  b.box(9.4, 4, T, 11.4, 7, T + 0.5, { shift: 1 });
  // the 2 × 20 header along the far long edge
  b.box(1.4, D - 2.4, T, 12.6, D - 0.6, T + 1.4, { shift: 2 });
  for (let k = 0; k < 10; k++) for (const y of [D - 2, D - 1]) b.dot("g", [2 + k * 1.15, y, T + 1.4] as V3, 0.22);
  // USB, USB, Ethernet at the near short edge, standing a little proud of it
  const port = (y0: number, y1: number, z1: number) => {
    b.box(W - 4.6, y0, T, W + 0.8, y1, z1);
    b.face("c", [[W + 0.81, y0 + 0.55, T + 0.7], [W + 0.81, y1 - 0.55, T + 0.7], [W + 0.81, y1 - 0.55, z1 - 0.7], [W + 0.81, y0 + 0.55, z1 - 0.7]]);
  };
  port(0.4, 3.6, T + 3.2);
  port(4.1, 7.3, T + 3.2);
  port(7.8, 11.4, T + 2.8);
  return fine(b);
};

/** a close-up of printing: the nozzle under its heater block laying a bead on the top layer of a part */
I.printer = () => {
  const b = new Ic(), Z = 3.15, nx = 6.2, ny = 2.6, lay = 1.05, H = (z: number) => Z + z;
  // the part, its layers showing on its sides
  b.box(0, 0, 0, 10, 7, Z);
  for (let z = lay; z < Z - 0.1; z += lay) {
    b.line("e", [[10, 0, z], [10, 7, z]], ' style="stroke-width:.4" opacity=".7"');
    b.line("e", [[0, 7, z], [10, 7, z]], ' style="stroke-width:.4" opacity=".7"');
  }
  // the top layer: beads already laid behind, and the one being laid now (it ends under the nozzle)
  for (const y of [6.4, 5.15]) b.cyl(FX(), H(0.5), y, 0.6, 0, 10, { seg: 18 });
  b.cyl(FX(), H(0.5), ny + 1.25, 0.62, 0, nx, { seg: 18, shift: 1 });
  // the nozzle: its cone, its hex, the heater block above, and the throat
  const cx = nx, cy = ny + 1.25;
  b.frustum(FZ(), cx, cy, 0.35, 1.5, H(1.15), H(3.3), { seg: 28 });
  b.prism(FZ(), Array.from({ length: 6 }, (_, i) => [cx + 1.9 * Math.cos(i * Math.PI / 3 + Math.PI / 6), cy + 1.9 * Math.sin(i * Math.PI / 3 + Math.PI / 6)] as V2), null, H(3.3), H(4.4));
  b.box(cx - 2.6, cy - 2.2, H(4.4), cx + 2.6, cy + 2.2, H(7.6));
  b.dot("c", [cx + 2.6, cy - 0.6, H(6)] as V3, 0.55);
  b.cyl(FZ(), cx, cy, 0.95, H(7.6), H(10));
  return fine(b);
};

/** almost straight from the front: a part with a ledge sticking out, held up by a row of supports from the bed */
I.supports = () => {
  const b = new Ic();
  // a front view, with a little depth up and to the right
  const dx = 2, dy = -1.3;
  const front = (x0: number, z0: number, x1: number, z1: number) => [[x0, -z0], [x1, -z0], [x1, -z1], [x0, -z1]] as V2[];
  const top = (x0: number, x1: number, z: number) => [[x0, -z], [x1, -z], [x1 + dx, -z + dy], [x0 + dx, -z + dy]] as V2[];
  const side = (x: number, z0: number, z1: number) => [[x, -z0], [x + dx, -z0 + dy], [x + dx, -z1 + dy], [x, -z1]] as V2[];
  const block = (x0: number, z0: number, x1: number, z1: number, cls = ["l", "t", "r"], w = 0.7) => {
    const a = ` style="stroke-width:${w}"`;
    b.path(cls[1], top(x0, x1, z1)).path("e", top(x0, x1, z1), true, a);
    b.path(cls[2], side(x1, z0, z1)).path("e", side(x1, z0, z1), true, a);
    b.path(cls[0], front(x0, z0, x1, z1)).path("e", front(x0, z0, x1, z1), true, a);
  };
  // the bed
  block(-1.5, -1, 18.5, 0, ["m", "m", "r"]);
  // the supports: thin columns under the ledge, a hair short of it, joined by a zigzag
  const z1 = 7.5;
  for (let k = 0; k < 6; k++) {
    const x = 6.2 + k * 2;
    b.path("t", front(x, 0, x + 0.6, z1)).path("e", front(x, 0, x + 0.6, z1), true, ' style="stroke-width:.4"');
  }
  const zz: V2[] = [];
  for (let k = 0; k <= 10; k++) zz.push([6.5 + k * 1, -(k % 2 ? 6.6 : 1)]);
  b.path("e", zz, false, ' style="stroke-width:.35" opacity=".7"');
  b.path("e d", [[5.8, -7.8], [17.4, -7.8]], false, ' style="stroke-width:.45"');
  // the part: a post with a ledge out over the supports
  block(0, 0, 4.8, 11.5);
  block(4.8, 8.1, 17, 11.5);
  return b;
};
