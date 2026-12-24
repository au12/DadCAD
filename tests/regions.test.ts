// The closed areas of a sketch (what Extrude fills): counted and measured against areas worked out by hand, on sketches
// big enough that the quick ways of finding them (only curves whose boxes meet are tried against each other; vertices
// merged by numbered squares) would show if they lost a crossing or a corner. Areas are of the drawn polygons, so a
// round region is compared with its 48-a-turn polygon's tolerance (2e-3 of the area).
import { check, XY } from "/tests/lib";
import { findRegions, pointInRegion } from "/src/core/regions";
import { ensureSystemGeometry } from "/src/core/solver";

function sketch() {
  const sk: any = { id: "s", name: "s", type: "sketch", plane: XY, points: [], entities: [], constraints: [] };
  ensureSystemGeometry(sk);
  let n = 0;
  const pt = (x: number, y: number) => { const id = "q" + n++; sk.points.push({ id, x, y }); return id; };
  const line = (a: string, b: string) => sk.entities.push({ id: "e" + n++, kind: "line", p1: a, p2: b });
  const rect = (x: number, y: number, w: number, h: number) => { const a = pt(x, y), b = pt(x + w, y), c = pt(x + w, y + h), d = pt(x, y + h); line(a, b); line(b, c); line(c, d); line(d, a); };
  const circle = (x: number, y: number, r: number) => sk.entities.push({ id: "e" + n++, kind: "circle", c: pt(x, y), r });
  return { sk, pt, line, rect, circle };
}
const close = (a: number, b: number, rel = 2e-3) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(b));
const areas = (sk: any) => findRegions(sk).map((r) => r.area).sort((a, b) => a - b);

// a hundred plates with a hole each, a long way from the origin: 200 areas, every one the right size
{
  const s = sketch();
  for (let i = 0; i < 100; i++) { const x = 5000 + (i % 10) * 14, y = -3000 + Math.floor(i / 10) * 12; s.rect(x, y, 10, 8); s.circle(x + 5, y + 4, 2); }
  const a = areas(s.sk), disc = Math.PI * 4;
  check("100 plates with holes: 200 areas", a.length === 200, `${a.length}`);
  check("… each hole π·2²", a.slice(0, 100).every((v) => close(v, disc)), `${a[0]} … ${a[99]}`);
  check("… each plate 80 less its hole", a.slice(100).every((v) => close(v, 80 - disc)), `${a[100]} … ${a[199]}`);
  check("… adding up to the plates", close(a.reduce((x, y) => x + y, 0), 8000, 1e-9));
}
// two circles that overlap: two crescents and the lens between
{
  const s = sketch(); s.circle(0, 0, 5); s.circle(6, 0, 5);
  const a = areas(s.sk), lens = 2 * 25 * Math.acos(6 / 10) - 3 * Math.sqrt(100 - 36);
  check("two circles: three areas", a.length === 3, `${a.length}`);
  check("… the lens", close(a[0], lens, 1e-2), `${a[0]} vs ${lens}`); // (a thin shape between two 48-sided circles)
  check("… the crescents", close(a[1], Math.PI * 25 - lens) && close(a[2], Math.PI * 25 - lens));
}
// a rectangle cut by a line that runs past both sides, and by one that stops inside (which cuts nothing)
{
  const s = sketch(); s.rect(0, 0, 20, 10); s.line(s.pt(5, -3), s.pt(5, 13)); s.line(s.pt(12, 2), s.pt(12, 8));
  const a = areas(s.sk);
  check("a line across a rectangle makes two areas; a line inside makes none", a.length === 2 && close(a[0], 50, 1e-9) && close(a[1], 150, 1e-9), a.join(" "));
}
// frames inside frames: each area is its outline less what's inside it
{
  const s = sketch(); s.rect(0, 0, 40, 40); s.rect(5, 5, 30, 30); s.rect(10, 10, 20, 20); s.circle(20, 20, 4);
  const rs = findRegions(s.sk), a = rs.map((r) => r.area).sort((x, y) => x - y);
  const want = [Math.PI * 16, 400 - Math.PI * 16, 900 - 400, 1600 - 900].sort((x, y) => x - y);
  check("nested frames: four areas, each less what's inside", a.length === 4 && a.every((v, i) => close(v, want[i])), a.join(" "));
  check("… three of them with a hole", rs.filter((r) => r.holes.length === 1).length === 3);
}
// a row of squares sharing sides (corners where three and four lines meet), drawn as separate rectangles
{
  const s = sketch();
  for (let i = 0; i < 30; i++) for (let j = 0; j < 4; j++) s.rect(i * 3, j * 3, 3, 3);
  const a = areas(s.sk);
  check("120 squares sharing sides: 120 areas of 9", a.length === 120 && a.every((v) => close(v, 9, 1e-9)), `${a.length}`);
}
// a grid drawn as long lines: every cell found (each line crosses every line the other way)
{
  const s = sketch();
  for (let i = 0; i <= 20; i++) { s.line(s.pt(i * 2.5, -1), s.pt(i * 2.5, 31)); s.line(s.pt(-1, i * 1.5), s.pt(51, i * 1.5)); }
  const a = areas(s.sk);
  check("21 × 21 crossing lines: 400 cells", a.length === 400 && a.every((v) => close(v, 3.75, 1e-7)), `${a.length}: ${a[0]} … ${a[399]}`);
}
// ---- v0.28: what touches and what only just crosses
/** no spot in two shapes: their areas add up to what they cover together (counted on a fine sheet) */
const covered = (sk: any, step = 0.05) => { const rs = findRegions(sk); let xs = 1e9, ys = 1e9, xe = -1e9, ye = -1e9; for (const r of rs) for (const p of r.outer.poly) { xs = Math.min(xs, p[0]); ys = Math.min(ys, p[1]); xe = Math.max(xe, p[0]); ye = Math.max(ye, p[1]); } let twice = 0; for (let x = xs + step / 3; x < xe; x += step) for (let y = ys + step / 3; y < ye; y += step) if (rs.filter((r) => pointInRegion([x, y], r)).length > 1) twice++; return { rs, twice }; };
{
  // a circle touching all four sides of a box, at many sizes and places (rounding decides whether it touches once or twice)
  const wrong: string[] = [];
  for (let i = 0; i < 60; i++) {
    const s = sketch(), x = i * 0.37 - 9, y = 3.1 - i * 0.21, r = 1.3 + i * 0.173;
    s.rect(x - r, y - r, 2 * r, 2 * r); s.circle(x, y, r);
    const { rs, twice } = i < 6 ? covered(s.sk) : { rs: findRegions(s.sk), twice: 0 }, a = rs.map((q) => q.area).sort((p, q) => p - q), corner = (r * r * (4 - Math.PI)) / 4;
    if (a.length !== 5 || twice || !close(a[4], Math.PI * r * r, 4e-3) || !a.slice(0, 4).every((v) => Math.abs(v - corner) < 4e-3 * Math.PI * r * r)) wrong.push(`r ${r.toFixed(3)}: ${a.map((v) => v.toFixed(3)).join(" ")}${twice ? ", overlapping" : ""}`);
  }
  check("a circle that touches a box's four sides: the circle and four corners", !wrong.length, `${wrong.length} wrong: ${wrong.slice(0, 3).join(" · ")}`);
}
{
  // a spline through a point that lies on the box's side, and out the other side
  const s = sketch(); s.rect(-7, -3.5, 7, 6.5);
  const p = [[5, -5.5], [7, 4], [-7, -1.5], [-7.5, 1.5]].map(([x, y]) => s.pt(x, y)); s.sk.entities.push({ id: "sp", kind: "spline", pts: p } as any);
  const { rs, twice } = covered(s.sk), a = rs.map((r) => r.area);
  check("a spline with a point of its own on a box's side cuts the box in two", a.length === 2 && !twice && close(a[0] + a[1], 45.5, 1e-6), a.join(" "));
}
{
  // its tip just through a line, for ever less: two crossings close together, one small shape beyond
  const wrong: string[] = [];
  for (const deep of [1, 0.3, 0.1, 0.03, 0.01]) {
    const s = sketch(), top = 6 - deep; s.rect(-8, 0, 16, top);
    s.sk.entities.push({ id: "sp", kind: "spline", pts: [[-6, -2], [0, 6], [6, -2]].map(([x, y]) => s.pt(x, y)) } as any);
    const { rs } = { rs: findRegions(s.sk) };
    if (rs.length !== 4) wrong.push(`${deep} mm through: ${rs.map((r) => r.area.toFixed(4)).join(" ")}`);
  }
  check("a spline's tip through a line, a millimetre or a hundredth: what's inside, both sides of it, and the tip", !wrong.length, wrong.join(" · "));
}
{
  const s = sketch(); s.sk.entities.push({ id: "sp", kind: "spline", closed: true, pts: [[-6, -3], [6, 3], [6, -3], [-6, 3]].map(([x, y]) => s.pt(x, y)) } as any);
  const { rs, twice } = covered(s.sk);
  check("a spline drawn as a figure of eight: two shapes, the same size", rs.length === 2 && !twice && close(rs[0].area, rs[1].area, 1e-6), rs.map((r) => r.area).join(" "));
  // a closed spline drawn clockwise with a circle in it: a ring and the circle
  const t = sketch(), ring = [[0, 8], [8, 0], [0, -8], [-8, 0]].map(([x, y]) => t.pt(x, y)); t.sk.entities.push({ id: "sp", kind: "spline", closed: true, pts: ring } as any); t.circle(1, 1, 2);
  const q = findRegions(t.sk).map((r) => [r.holes.length, r.area]);
  check("a circle in a closed spline drawn clockwise is a hole in it", q.length === 2 && q[0][0] === 1 && close(q[1][1], Math.PI * 4), JSON.stringify(q));
}
