// STEP files from other CAD programs. SolidWorks, Onshape, NX and Creo write a rod's side as two circles with no seam
// between them, a dome as one: up to v0.27 those came in with no surface there, in a part called sound (a dome 0 mm³, a
// camera mount from Onshape 17 % light). Every part here is read back and weighed both ways, by the kernel and by its
// triangles, then slotted right through: a face that only looks right falls apart there.
import { K, build, check, near, withWasmlib } from "./lib";
import { XY, XZ, type V3 } from "../src/kernel/geom/api";
import { meshMass } from "../src/kernel/verify";
import { arc, coneSurface, frameOf, lineCurve, planeSurface, reverse } from "../src/kernel/geom/nurbs";
import { facesToBody } from "../src/kernel/geom/wasmlib";
import { noSeams, rounded, StepText } from "./foreignstep";

const fine = { tolerance: 0.005, angularTolerance: 0.1 }, size = (s: any) => meshMass(s.mesh(fine)).volume;
const read = (text: string): Promise<any> => K.importStep(new TextEncoder().encode(text));
const slot = () => K.boxBetween([-1.7, -40, -40], [2.1, 40, 40]);
await build([]);
// (it's DadCAD's own reader this tests, on the kernel it's for, whatever kernel the rest runs on)
await withWasmlib(async () => {
  // ---------------------------------------------------------------- everyday round parts, their seams taken out
  {
    const turned = (pts: number[][]) => { let p: any = K.pen(pts[0] as any); for (const q of pts.slice(1)) p = p.lineTo(q); return p.close().revolve(XZ, [0, 0, 1], {}); };
    const ring = () => (K.pen([12, 0]).arcTo([8, 0], [10, 2]).arcTo([12, 0], [10, -2]).close() as any).revolve(XZ, [0, 0, 1], {});
    const off = (x: number, y: number, z: number) => K.box(40, 40, 40).translate([x, y, z]);
    const parts: Record<string, () => any> = {
      "a rod": () => K.cylinder(5, 12),
      "a tube": () => K.cylinder(8, 12).cut(K.cylinder(5, 20, [0, 0, -4])),
      "a frustum": () => turned([[0, 0], [8, 0], [4, 10], [0, 10]]),
      "a pointed cone": () => turned([[0, 0], [8, 0], [0, 10]]),
      "a ball": () => K.sphere(10),
      "a dome": () => K.sphere(10).cut(off(0, 0, -40)),
      "most of a ball": () => K.sphere(10).cut(off(0, 0, -46)),
      "a dome on its side": () => K.sphere(10).cut(off(20, 0, -20)),
      "a ball with a flat top and bottom": () => K.sphere(10).cut(off(0, 0, 5)).cut(off(0, 0, -46)),
      "a bead": () => K.sphere(10).cut(K.cylinder(3, 40, [0, 0, -20])),
      "a bead bored crossways": () => K.sphere(10).cut(K.cylinder(3, 40, [-20, 0, 0], [1, 0, 0])),
      "a ball on a stick": () => K.sphere(10).fuse(K.cylinder(3, 30, [0, 0, 0], [0.6, 0, 0.8])),
      "a ring": ring,
      "a ring with a hole": () => ring().cut(K.cylinder(1, 40, [10, 0, -20])),
      "half a ring": () => ring().cut(off(0, 0, 0)),
      "a rod with rounded ends": () => { const c = K.cylinder(8, 12); return c.fillet(c.edges.filter((e) => e.geomType === "CIRCLE"), 2); },
      "a rod with a cross hole": () => K.cylinder(8, 20).cut(K.cylinder(3, 40, [-20, 0, 10], [1, 0, 0])),
      "a rod cut askew": () => K.cylinder(8, 20).cut(K.box(60, 60, 30).rotate(25, [0, 0, 0], [1, 0, 0]).translate([0, 0, 14])),
      "a cone with a cross hole": () => turned([[0, 0], [8, 0], [0, 20]]).cut(K.cylinder(2, 40, [-20, 0, 6], [1, 0, 0])),
      "a turned knob": () => (K.pen([0, 0]).lineTo([8, 0]).bezierTo([0, 20], [14, 6], [6, 20]).close() as any).revolve(XZ, [0, 0, 1], {}),
      "a post drawn as a spline": () => (K.interpolated([[8, 0], [0, 6], [-8, 0], [0, -6], [8, 0]], 1e-4) as any).extrude(XY, 10),
      "a plate with domes and sockets": () => { let b: any = K.box(60, 20, 6); for (const x of [-20, -8]) b = b.fuse(K.sphere(5).translate([x, 0, 6])); for (const x of [8, 20]) b = b.cut(K.sphere(5).translate([x, 0, 8])); return b; },
    };
    const wrong: string[] = []; let cuts = 0;
    for (const [name, make] of Object.entries(parts)) {
      const s = make(), want = size(s), slotted = size(s.cut(slot())), { text, cut } = noSeams(await K.exportStep([{ shape: s, name: "part" }]).text()); cuts += cut;
      for (const [how, t] of [["", text], [", to six digits", rounded(text, 6)]] as const) try {
        const r = await read(t), v = r.volume(), m = size(r);
        if (!r.isValid() || r.solids().length !== s.solids().length || !near(v, want, 4e-3) || !near(m, want, 3e-3)) wrong.push(`${name}${how}: ${v.toFixed(1)} and ${m.toFixed(1)} for ${want.toFixed(1)}`);
        else { const c = size(r.cut(slot())); if (Math.abs(c - slotted) > 3e-3 * want) wrong.push(`${name}${how}, slotted: ${c.toFixed(1)} for ${slotted.toFixed(1)}`); }
      } catch (e: any) { wrong.push(`${name}${how}: ${e.message}`); }
    }
    check(`STEP without seams: ${Object.keys(parts).length} round parts come back whole, and can be cut`, !wrong.length && cuts > 25, wrong.join("; "));
  }

  // ---------------------------------------------------------------- domes, whichever way the ball under them is turned
  {
    const cap = (h: number) => Math.PI * (2000 / 3 - 100 * h + h ** 3 / 3), wrong: string[] = []; let n = 0;
    for (const h of [0, -6, 6]) for (const ax of [[0, 0, 1], [0, 0, -1], [0, 1, 0], [0.3, 0.7, 0.5], [0, 0.99, -0.12]]) for (const pieces of [1, 2, 3]) {
      n++;
      const t = new StepText(), l = Math.hypot(...ax), z = ax.map((a) => a / l), e = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], d = e[0] * z[0] + e[1] * z[1] + e[2] * z[2], x = e.map((a, i) => a - d * z[i]), k = Math.hypot(...x), r = Math.sqrt(100 - h * h);
      const ball = t.w(`SPHERICAL_SURFACE('',#${t.frame([0, 0, 0], z, x.map((a) => a / k))},10.)`), flat = t.w(`PLANE('',#${t.frame([0, 0, h], [0, 0, -1], [1, 0, 0])})`), rim = t.w(`CIRCLE('',#${t.frame([0, 0, h], [0, 0, 1], [1, 0, 0])},${r.toFixed(10)})`);
      const V = Array.from({ length: pieces }, (_, i) => { const a = (2 * Math.PI * i) / pieces + 0.3; return t.vertex([r * Math.cos(a), r * Math.sin(a), h]); }), E = V.map((v, i) => t.edge(v, V[(i + 1) % pieces], rim));
      try { const s = await read(t.solid([t.face(ball, true, E), t.face(flat, true, [...E].reverse().map((q) => -q))])); if (!s.isValid() || !near(s.volume(), cap(h), 4e-3) || !near(size(s), cap(h), 3e-3)) wrong.push(`from ${h}, axis ${ax}, rim in ${pieces}: ${s.volume().toFixed(1)} and ${size(s).toFixed(1)} for ${cap(h).toFixed(1)}`); }
      catch (q: any) { wrong.push(`from ${h}, axis ${ax}, rim in ${pieces}: ${q.message}`); }
    }
    check(`STEP domes: ${n} of them, from a shallow cap to most of a ball`, !wrong.length, wrong.slice(0, 5).join("; "));
  }

  // ---------------------------------------------------------------- a cone in degrees, and one cut along its axis (a hyperbola)
  {
    // a countersink's cone: 41° to its axis, from 3 mm to 8 mm across the middle
    const t = new StepText(), a = (41 * Math.PI) / 180, H = 5 / Math.tan(a), cone = t.w(`CONICAL_SURFACE('',#${t.frame([0, 0, 0], [0, 0, 1], [1, 0, 0])},3.,41.)`);
    const lo = t.vertex([3, 0, 0]), hi = t.vertex([-8, 0, H]), c0 = t.edge(lo, lo, t.w(`CIRCLE('',#${t.frame([0, 0, 0], [0, 0, 1], [1, 0, 0])},3.)`)), c1 = t.edge(hi, hi, t.w(`CIRCLE('',#${t.frame([0, 0, H], [0, 0, 1], [1, 0, 0])},8.)`));
    const s = await read(t.solid([t.face(cone, true, [c0], [-c1]), t.face(t.w(`PLANE('',#${t.frame([0, 0, 0], [0, 0, -1], [1, 0, 0])})`), true, [-c0]), t.face(t.w(`PLANE('',#${t.frame([0, 0, H], [0, 0, 1], [1, 0, 0])})`), true, [c1])], true));
    const want = (Math.PI * H * (9 + 24 + 64)) / 3;
    check("STEP: a cone's angle in degrees, its two rims' corners on opposite sides", s.isValid() && near(s.volume(), want, 2e-3) && near(size(s), want, 2e-3), `${s.volume()} ${size(s)} vs ${want}`);
  }
  {
    // a cone 10 mm round at the bottom and 20 mm high, what's beyond x = 4 cut away: its flat side is bounded by a hyperbola
    const t = new StepText(), H = 20, R = 10, x0 = 4, slope = R / H, y0 = Math.sqrt(R * R - x0 * x0);
    const a = t.vertex([x0, -y0, 0]), b = t.vertex([x0, y0, 0]);
    const circle = t.w(`CIRCLE('',#${t.frame([0, 0, 0], [0, 0, 1], [1, 0, 0])},10.)`);
    // (H − z)·slope = √(x0² + y²): in the plane x = x0, opening downwards from z = H − x0 / slope
    const hyper = t.w(`HYPERBOLA('',#${t.frame([x0, 0, H], [1, 0, 0], [0, 0, -1])},${(x0 / slope).toFixed(10)},${x0.toFixed(10)})`);
    const arc = t.edge(b, a, circle), cut = t.edge(a, b, hyper), base = t.edge(a, b, t.line([x0, 0, 0], [0, 1, 0]));
    const cone = t.w(`CONICAL_SURFACE('',#${t.frame([0, 0, 0], [0, 0, -1], [1, 0, 0])},10.,${Math.atan(slope).toFixed(12)})`);
    const text = t.solid([t.face(cone, true, [arc, cut]), t.face(t.w(`PLANE('',#${t.frame([x0, 0, 0], [1, 0, 0], [0, 1, 0])})`), true, [base, -cut]), t.face(t.w(`PLANE('',#${t.frame([0, 0, 0], [0, 0, -1], [1, 0, 0])})`), true, [-arc, -base])]);
    let want = 0; const N = 40000; for (let i = 0; i < N; i++) { const r = R * (1 - (i + 0.5) / N), w = r > x0 ? r * r * (Math.PI - Math.acos(x0 / r)) + x0 * Math.sqrt(r * r - x0 * x0) : Math.PI * r * r; want += (w * H) / N; }
    const s = await read(text);
    check("STEP: a cone cut along its axis, edged by a hyperbola", s.isValid() && near(s.volume(), want, 2e-3) && near(size(s), want, 2e-3), `${s.volume()} ${size(s)} vs ${want}`);
  }

  // ---------------------------------------------------------------- a file made loosely, and one edge drawn twice
  {
    // a bush whose bore is drawn 0.03 mm bigger than the circles that edge it: which edges are one is the file's to say
    const t = new StepText(), pl = (z: number, up: number) => t.w(`PLANE('',#${t.frame([0, 0, z], [0, 0, up], [1, 0, 0])})`), side = (r: number) => t.w(`CYLINDRICAL_SURFACE('',#${t.frame([0, 0, 0], [0, 0, 1], [1, 0, 0])},${r})`);
    const rim = (r: number, z: number) => { const v = t.vertex([r, 0, z]); return t.edge(v, v, t.w(`CIRCLE('',#${t.frame([0, 0, z], [0, 0, 1], [1, 0, 0])},${r.toFixed(3)})`)); };
    const [a0, a1, b0, b1] = [rim(9, 0), rim(9, 12), rim(5, 0), rim(5, 12)];
    const s = await read(t.solid([t.face(side(9), true, [a0], [-a1]), t.face(side(5.03), false, [b1], [-b0]), t.face(pl(0, -1), true, [-a0], [b0]), t.face(pl(12, 1), true, [a1], [-b1])]));
    check("STEP: a bore drawn 0.03 mm off its own edges", s.isValid() && s.faces.length === 4 && near(size(s), Math.PI * 12 * (81 - 25), 1e-2), `${size(s)} vs ${Math.PI * 12 * 56}`);
  }
  {
    // a block whose front is in three pieces, the lowest with a spur of no width running up between the other two
    const p = (x: number, z: number): V3 => [x, 0, z], q = (x: number, z: number): V3 => [x, 6, z];
    const flat = (o: V3, z: V3, x: V3, pts: V3[], ids: string[]) => { const f = frameOf(o, z, x); return { surface: planeSurface(f, -30, 30, -30, 30), reversed: false, loops: [{ curves: pts.map((a, i) => lineCurve(a, pts[(i + 1) % pts.length])), senses: pts.map(() => 1), ids }] }; };
    const faces = [
      flat([0, 0, 0], [0, -1, 0], [1, 0, 0], [p(0, 0), p(10, 0), p(10, 5), p(5, 5), p(5, 10), p(5, 5), p(0, 5)], ["a", "b", "c", "up", "down", "d", "e"]),
      flat([0, 0, 0], [0, -1, 0], [1, 0, 0], [p(0, 5), p(5, 5), p(5, 10), p(0, 10)], ["d", "down", "f", "g"]),
      flat([0, 0, 0], [0, -1, 0], [1, 0, 0], [p(5, 5), p(10, 5), p(10, 10), p(5, 10)], ["c", "h", "i", "up"]),
      flat([0, 6, 0], [0, 1, 0], [1, 0, 0], [q(0, 0), q(0, 10), q(10, 10), q(10, 0)], ["j", "k", "l", "m"]),
      flat([0, 0, 0], [0, 0, -1], [1, 0, 0], [p(0, 0), q(0, 0), q(10, 0), p(10, 0)], ["n", "m", "o", "a"]),
      flat([0, 0, 10], [0, 0, 1], [1, 0, 0], [p(0, 10), p(5, 10), p(10, 10), q(10, 10), q(0, 10)], ["f", "i", "r", "k", "s"]),
      flat([0, 0, 0], [-1, 0, 0], [0, 1, 0], [p(0, 0), p(0, 5), p(0, 10), q(0, 10), q(0, 0)], ["e", "g", "s", "j", "n"]),
      flat([10, 0, 0], [1, 0, 0], [0, 1, 0], [p(10, 0), q(10, 0), q(10, 10), p(10, 10), p(10, 5)], ["o", "l", "r", "h", "b"]),
    ];
    const r = facesToBody(faces as any, 1e-4), s: any = r.body;
    check("a face with a spur of no width between two others", r.solid && s.isValid() && near(size(s), 600, 1e-6), `${r.solid} ${size(s)}`);
  }

  {
    // two blocks a slot has cut apart, the slot exactly as deep as they're thick: its floor lies in their underside, and each
    // side is two faces that hang together by a line. (Two edges of one face in one place: SMLib made one of them, and a part
    // from Printables came in as a mesh)
    const q = (x: number, y: number, z: number): V3 => [x, y, z];
    const flat = (o: V3, z: V3, x: V3, pts: V3[], ids: string[]) => ({ surface: planeSurface(frameOf(o, z, x), -30, 30, -30, 30), reversed: false, loops: [{ curves: pts.map((a, i) => lineCurve(a, pts[(i + 1) % pts.length])), senses: pts.map(() => 1), ids }] });
    const X = [0, 10, 12, 22];
    const front = (y: number, k: string) => [q(X[0], y, 0), q(X[1], y, 0), q(X[2], y, 0), q(X[3], y, 0), q(X[3], y, 8), q(X[2], y, 8), q(X[2], y, 0), q(X[1], y, 0), q(X[1], y, 8), q(X[0], y, 8)].map((p) => ({ p, k }));
    const ids = ["a", "n", "b", "c", "d", "e", "m", "f", "g", "h"], side = (y: number, k: string) => front(y, k).map((x) => x.p);
    const wall = (x: number, up: V3, names: string[], out: boolean) => flat([x, 0, 0], up, [0, 1, 0], out ? [q(x, 0, 0), q(x, 10, 0), q(x, 10, 8), q(x, 0, 8)] : [q(x, 0, 0), q(x, 0, 8), q(x, 10, 8), q(x, 10, 0)], names);
    const faces = [
      flat([0, 0, 0], [0, -1, 0], [1, 0, 0], side(0, "0"), ids.map((i) => i + 0)),
      { ...flat([0, 10, 0], [0, 1, 0], [1, 0, 0], side(10, "1").reverse(), ["g", "f", "m", "e", "d", "c", "b", "n", "a", "h"].map((i) => i + 1)) },
      flat([0, 0, 0], [0, 0, -1], [1, 0, 0], [q(0, 0, 0), q(0, 10, 0), q(10, 10, 0), q(12, 10, 0), q(22, 10, 0), q(22, 0, 0), q(12, 0, 0), q(10, 0, 0)], ["u0", "a1", "n1", "b1", "u3", "b0", "n0", "a0"]),
      flat([0, 0, 0], [0, 0, 1], [1, 0, 0], [q(10, 0, 0), q(12, 0, 0), q(12, 10, 0), q(10, 10, 0)], ["m0", "u2", "m1", "u1"]),
      flat([0, 0, 8], [0, 0, 1], [1, 0, 0], [q(0, 0, 8), q(10, 0, 8), q(10, 10, 8), q(0, 10, 8)], ["g0", "t1", "g1", "t0"]),
      flat([0, 0, 8], [0, 0, 1], [1, 0, 0], [q(12, 0, 8), q(22, 0, 8), q(22, 10, 8), q(12, 10, 8)], ["d0", "t3", "d1", "t2"]),
      wall(0, [-1, 0, 0], ["h0", "t0", "h1", "u0"], false), wall(12, [-1, 0, 0], ["e0", "t2", "e1", "u2"], false),
      wall(10, [1, 0, 0], ["u1", "f1", "t1", "f0"], true), wall(22, [1, 0, 0], ["u3", "c1", "t3", "c0"], true),
    ];
    const r = facesToBody(faces as any, 1e-4), b: any = r.body;
    check("a slot exactly as deep as the part is thick", r.solid && b.isValid() && near(b.volume(), 1600, 1e-9) && near(size(b), 1600, 1e-6), `${r.solid} ${r.failed} ${b.volume()} ${size(b)}`);
  }
  {
    // a rod cut on a slant that just reaches its rim: its side's outline goes round once, and back, and touches itself there
    const f = frameOf([0, 0, 0], [0, 0, 1], [1, 0, 0]), slant = (c: any) => ({ ...c, arc: undefined, P: c.P.map((v: number, i: number) => (i % 3 === 2 ? c.P[i - 2] + 5 : v)) });
    const ring = [arc(f, 5, 5, Math.PI, 2 * Math.PI), arc(f, 5, 5, 2 * Math.PI, 3 * Math.PI)], top = ring.map(slant), back = (cs: any[]) => [...cs].reverse().map((c) => reverse(c));
    for (const start of [0.6, 2.9, 4]) for (const named of [false, true]) {
      const loop = (curves: any[], ids: string[]) => ({ curves, senses: curves.map(() => 1), ...(named ? { ids } : {}) });
      const faces = [
        { surface: coneSurface(frameOf([0, 0, 0], [0, 0, 1], [Math.cos(start), Math.sin(start), 0]), 5, 0, -1, 11), reversed: false, loops: [loop([...ring, ...back(top)], ["a", "b", "d", "c"])] },
        { surface: planeSurface(frameOf([0, 0, 0], [0, 0, -1], [1, 0, 0]), -9, 9, -9, 9), reversed: false, loops: [loop(back(ring), ["b", "a"])] },
        { surface: planeSurface(frameOf([0, 0, 5], [-1, 0, 1], [0, 1, 0]), -9, 9, -9, 9), reversed: false, loops: [loop(top, ["c", "d"])] },
      ];
      const r = facesToBody(faces as any, 1e-3), b: any = r.body, want = Math.PI * 25 * 5;
      check(`a rod cut on a slant just to its rim, its surface started at ${start}${named ? ", edges named" : ""}`, r.solid && b.isValid() && near(b.volume(), want, 1e-6) && near(size(b), want, 3e-3) && b.faces.length === 3, `${r.solid} ${r.failed} ${b.volume()} ${size(b)} for ${want}`);
    }
  }

  // ---------------------------------------------------------------- what's written: plain shapes, whatever the kernel holds them as
  {
    const turned = (pts: number[][]) => { let p: any = K.pen(pts[0] as any); for (const q of pts.slice(1)) p = p.lineTo(q); return p.close().revolve(XZ, [0, 0, 1], {}); };
    const ring = (h: number) => (K.pen([12, h]).arcTo([8, h], [10, h + 2]).arcTo([12, h], [10, h - 2]).close() as any).revolve(XZ, [0, 0, 1], {});
    const kinds = async (s: any) => { const text = await K.exportStep([{ shape: s, name: "part" }]).text(), n = (re: RegExp) => (text.match(re) ?? []).length; return { text, spline: n(/B_SPLINE_SURFACE/g), curve: n(/B_SPLINE_CURVE/g), ring: n(/=TOROIDAL_SURFACE/g), ball: n(/=SPHERICAL_SURFACE/g), rod: n(/=CYLINDRICAL_SURFACE/g), cone: n(/=CONICAL_SURFACE/g), solids: n(/MANIFOLD_SOLID_BREP/g), open: n(/OPEN_SHELL/g) }; };
    const pin = turned([[0, 0], [8, 0], [8, 3], [4, 3], [4, 20], [3, 21], [0, 21]]), a = await kinds(pin);
    check("a turned pin is written as rods, a cone and flats, not splines", !a.spline && !a.curve && a.rod === 2 && a.cone === 1, JSON.stringify({ ...a, text: "" }));
    const b0: any = K.box(30, 20, 10), rounded_ = b0.fillet(b0.edges, 2), b = await kinds(rounded_);
    check("a block rounded all over as rods, balls and flats", !b.spline && !b.curve && b.rod === 12 && b.ball === 8, JSON.stringify({ ...b, text: "" }));
    const sat = (K.box(40, 40, 4) as any).fuse(ring(6)), c = await kinds(sat), back = await read(c.text);
    check("a ring just touching the plate it stands on: two solids, not a surface", !c.open && c.solids === 2 && !c.spline && back.isValid() && back.solids().length === 2 && near(size(back), size(sat), 1e-6), `${c.solids} solids, ${c.open} open; ${size(back)} for ${size(sat)}`);
  }
});
