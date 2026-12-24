// STEP as other CAD programs write it, for the tests: faces that go right round something with no seam in them
// (Parasolid, ACIS and Creo leave it out), angles in degrees, corners rounded to so many digits.

/** a STEP text with every seam taken out: an edge a face uses twice, there and back, dropped and its loop opened there */
export function noSeams(text: string): { text: string; cut: number } {
  const E = new Map<number, { type: string; args: string; raw: string }>(), at = text.indexOf("DATA;") + 5;
  let max = 0, cut = 0;
  for (const m of text.slice(at, text.lastIndexOf("ENDSEC;")).matchAll(/#(\d+)\s*=\s*([^;]*);/g)) { const k = /^([A-Z_0-9]+)\s*\(([\s\S]*)\)$/.exec(m[2].trim()); E.set(+m[1], { type: k ? k[1] : "", args: k ? k[2] : "", raw: m[2].trim() }); max = Math.max(max, +m[1]); }
  const refs = (s: string) => [...s.matchAll(/#(\d+)/g)].map((m) => +m[1]), edge = (o: number) => refs(E.get(o)!.args).at(-1)!;
  const put = (raw: string) => { E.set(++max, { type: "", args: "", raw }); return max; };
  for (const f of [...E.values()]) if (f.type === "ADVANCED_FACE") {
    const inner = /\(([^()]*)\)/.exec(f.args)!, bounds = refs(inner[1]), made: number[] = [];
    for (const b of bounds) {
      const be = E.get(b)!, le = E.get(refs(be.args)[0])!;
      if (le.type !== "EDGE_LOOP") { made.push(b); continue; }
      let lists = [refs(le.args)]; const first = lists[0][0];
      for (let again = true; again;) {
        again = false;
        for (let i = 0; i < lists.length && !again; i++) { const l = lists[i]; for (let a = 0; a < l.length && !again; a++) for (let c = a + 1; c < l.length; c++) if (edge(l[a]) === edge(l[c])) { lists.splice(i, 1, l.slice(a + 1, c), [...l.slice(c + 1), ...l.slice(0, a)]); again = true; cut++; break; } }
      }
      lists = lists.filter((l) => l.length);
      const way = /\.F\.\s*$/.test(be.args) ? ".F." : ".T.";
      for (const l of lists) made.push(put(`${made.length ? "FACE_BOUND" : "FACE_OUTER_BOUND"}('',#${put(`EDGE_LOOP('',(${l.map((x) => "#" + x).join(",")}))`)},${way})`));
      // (a whole ball: a corner somewhere on it and no edges)
      if (!lists.length && bounds.length === 1) made.push(put(`FACE_OUTER_BOUND('',#${put(`VERTEX_LOOP('',#${refs(E.get(edge(first))!.args)[0]})`)},.T.)`));
    }
    f.raw = `ADVANCED_FACE(${f.args.replace(inner[0], `(${made.map((x) => "#" + x).join(",")})`)})`;
  }
  return { text: text.slice(0, at) + "\n" + [...E].map(([i, e]) => `#${i}=${e.raw};`).join("\n") + "\nENDSEC;\nEND-ISO-10303-21;\n", cut };
}
/** every number in it to `digits` places */
export const rounded = (text: string, digits: number) => text.replace(/-?\d+\.\d+(?:E[-+]?\d+)?/g, (m) => { const y = Number(Number(m).toFixed(digits)), u = String(Object.is(y, -0) ? 0 : y); return /[.e]/.test(u) ? u.toUpperCase() : u + "."; });

/** a STEP text put together by hand: `w` writes an entity and gives its number */
export class StepText {
  private lines: string[] = [];
  w(t: string) { this.lines.push(`#${this.lines.length + 1}=${t};`); return this.lines.length; }
  private n(x: number) { const y = Math.abs(x) < 1e-13 ? 0 : x; return y.toFixed(10); }
  point(p: number[]) { return this.w(`CARTESIAN_POINT('',(${p.map((x) => this.n(x)).join(",")}))`); }
  dir(p: number[]) { return this.w(`DIRECTION('',(${p.map((x) => this.n(x)).join(",")}))`); }
  frame(o: number[], z: number[], x: number[]) { return this.w(`AXIS2_PLACEMENT_3D('',#${this.point(o)},#${this.dir(z)},#${this.dir(x)})`); }
  vertex(p: number[]) { return this.w(`VERTEX_POINT('',#${this.point(p)})`); }
  line(p: number[], d: number[]) { return this.w(`LINE('',#${this.point(p)},#${this.w(`VECTOR('',#${this.dir(d)},1.)`)})`); }
  edge(a: number, b: number, curve: number, same = true) { return this.w(`EDGE_CURVE('',#${a},#${b},#${curve},.${same ? "T" : "F"}.)`); }
  /** `loops`: each a list of edges, a negative number for one run backwards */
  face(surface: number, same: boolean, ...loops: number[][]) {
    const bs = loops.map((l, i) => this.w(`${i ? "FACE_BOUND" : "FACE_OUTER_BOUND"}('',#${this.w(`EDGE_LOOP('',(${l.map((e) => "#" + this.w(`ORIENTED_EDGE('',*,*,#${Math.abs(e)},.${e > 0 ? "T" : "F"}.)`)).join(",")}))`)},.T.)`));
    return this.w(`ADVANCED_FACE('',(${bs.map((b) => "#" + b).join(",")}),#${surface},.${same ? "T" : "F"}.)`);
  }
  solid(faces: number[], degrees = false) {
    const so = this.w(`MANIFOLD_SOLID_BREP('',#${this.w(`CLOSED_SHELL('',(${faces.map((f) => "#" + f).join(",")}))`)})`);
    const mm = this.w(`(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))`), rad = this.w(`(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.))`), sr = this.w(`(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT())`);
    const deg = degrees ? this.w(`(CONVERSION_BASED_UNIT('DEGREE',#${this.w(`PLANE_ANGLE_MEASURE_WITH_UNIT(PLANE_ANGLE_MEASURE(1.745329251994E-2),#${rad})`)}) NAMED_UNIT(#${this.w(`DIMENSIONAL_EXPONENTS(0.,0.,0.,0.,0.,0.,0.)`)}) PLANE_ANGLE_UNIT())`) : rad;
    const cx = this.w(`(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${this.w(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-7),#${mm},'d','')`)})) GLOBAL_UNIT_ASSIGNED_CONTEXT((#${mm},#${deg},#${sr})) REPRESENTATION_CONTEXT('',''))`);
    this.w(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(#${so}),#${cx})`);
    return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('part','2026-01-01T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n${this.lines.join("\n")}\nENDSEC;\nEND-ISO-10303-21;\n`;
  }
}
