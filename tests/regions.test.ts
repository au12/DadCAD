// The closed areas of a sketch (what Extrude fills): counted and measured against areas worked out by hand, on sketches
// big enough that the quick ways of finding them (only curves whose boxes meet are tried against each other; vertices
// merged by numbered squares) would show if they lost a crossing or a corner. Areas are of the drawn polygons, so a
// round region is compared with its 48-a-turn polygon's tolerance (2e-3 of the area).
import { check, XY } from "/tests/lib";
import { findRegions } from "/src/core/regions";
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
