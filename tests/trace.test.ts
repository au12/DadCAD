// Edge tracing from the photo (sketcher/trace.ts): a dark shape on light paper comes back as its outline — straight
// sides as lines, round holes as closed curves — in pixel coordinates, close to where the edges are.
import { check } from "./lib";
import { traceEdges, otsu, simplify } from "../src/sketcher/trace";

const W = 400, H = 300;
const g = new Float32Array(W * H).fill(235);
// a 200 × 120 plate from (100, 90), with a 30 px radius hole at (250, 150); a little noise like a photo's
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 20;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const inPlate = x >= 100 && x < 300 && y >= 90 && y < 210, inHole = Math.hypot(x - 250 + 0.5, y - 150 + 0.5) < 30;
  g[y * W + x] = (inPlate && !inHole ? 40 : 235) + rnd();
}
check("trace: Otsu's threshold falls between paper and part", otsu(g) > 60 && otsu(g) < 215, String(otsu(g)));
const { prims, loops } = traceEdges(g, W, H);
const lines = prims.filter((p) => p.k === "line") as { a: [number, number]; b: [number, number] }[];
const curves = prims.filter((p) => p.k === "bez") as { b: [number, number][][]; closed?: boolean }[];
check("trace: the plate's outline and its hole", loops === 2, `${loops} loops, ${lines.length} lines, ${curves.length} curves`);
const long = lines.filter((l) => Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]) > 100);
check("trace: the plate's four sides come back as four long lines", long.length === 4, JSON.stringify(long.map((l) => [l.a.map(Math.round), l.b.map(Math.round)])));
const onEdge = long.every((l) => [l.a, l.b].every((p) => Math.min(Math.abs(p[0] - 100), Math.abs(p[0] - 300)) < 2 || Math.min(Math.abs(p[1] - 90), Math.abs(p[1] - 210)) < 2));
check("trace: …within a couple of pixels of the real edges", onEdge);
const hole = curves.find((c) => c.closed);
const holeR = hole ? hole.b.map((b) => Math.hypot(b[0][0] - 250, b[0][1] - 150)) : [];
check("trace: the hole is one closed curve, round, its radius about 30 px", !!hole && holeR.every((r) => Math.abs(r - 30) < 2), holeR.map((r) => r.toFixed(1)).join(" "));
check("trace: Douglas–Peucker keeps a straight run's ends only", simplify([[0, 0], [1, 0.01], [2, 0], [3, 0.02], [4, 0]], 0.5).length === 2);
