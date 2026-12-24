// What a printer has trouble with (src/kernel/printspots.ts), against answers worked out by hand: how far a shelf hangs
// out, how long a bridge is, what's small enough to snap or close up, and what turning the part does about it.
import { build, check, near, box, cylinder } from "./lib";
import type { PrintIssue } from "../src/kernel/printspots";

const spots = (t: any, ids: string[], o = {}) => (t.eng.printIssues(ids, 45, o) as PrintIssue[]).filter((i) => i.kind !== "foot");
const say = (l: PrintIssue[]) => l.map((i) => `${i.kind} ${i.size.toFixed(3)}`).join(", ") || "nothing";
const one = (name: string, l: PrintIssue[], kind: string, size: number, tol = 1e-5) => { const x = l.filter((i) => i.kind === kind); check(`${name}: ${kind} ${size}`, x.length === 1 && l.length === 1 && near(x[0].size, size, tol), say(l)); return x[0]; };

// a wall with a shelf 33 mm out of it, its outer corners rounded
const bracket = (r: string) => [box("w", 60, 5, 60), box("s", 60, 33, 5, { at: [0, -19, 30], op: "join", targets: ["w"] }),
  ...(+r ? [{ id: "f", name: "F", type: "fillet", edges: [{ body: "w", p: [-30, -35.5, 32.5] }, { body: "w", p: [30, -35.5, 32.5] }], faces: [], bodies: [], pickMode: "edges", radius: r }] : [])];
{
  const t = await build(bracket("0"));
  const s = one("a shelf off a wall", spots(t, ["w"]), "ledge", 33);
  check("  its fill stays inside it", s?.fix?.kind === "fill" && s.fix.distance === 32.9, JSON.stringify(s?.fix));
  const r = await build(bracket("8"));
  one("…with rounded corners it reaches as far", spots(r, ["w"]), "ledge", 33);
  // on its back the shelf stands up, and on its front edge the wall hangs over it
  check("turned on its back, nothing hangs", spots(r, ["w"], { down: [0, 1, 0] }).length === 0, say(spots(r, ["w"], { down: [0, 1, 0] })));
  const up = spots(r, ["w"], { down: [0, 0, 1] }), p = up.find((i) => i.kind === "ledge");
  check("upside down it's the shelf's other side, where it is on the part", !!p && near(p.size, 33) && near(p.point[2], 35, 1e-6), JSON.stringify(up));
}
{
  // ten out is ten (it read 9.9), and a lip two lines out prints by itself
  one("a ledge ten out", spots(await build([box("w", 30, 5, 30), box("s", 30, 10, 4, { at: [0, -7.5, 15], op: "join", targets: ["w"] })]), ["w"]), "ledge", 10);
  const lip = spots(await build([box("w", 30, 5, 30), box("s", 30, 0.8, 4, { at: [0, -2.9, 15], op: "join", targets: ["w"] })]), ["w"]);
  check("a lip 0.8 mm out is nothing", !lip.length, say(lip));
}
{
  // a shelf in a corner hangs from two walls; its free corner is as far from both
  const t = await build([box("w", 40, 5, 40), box("v", 5, 40, 40, { at: [-17.5, -17.5, 0], op: "join", targets: ["w"] }), box("s", 35, 35, 4, { at: [2.5, -20, 20], op: "join", targets: ["w"] })]);
  one("a shelf in a corner", spots(t, ["w"]), "ledge", 35);
}
{
  // 30 mm between two posts: walls under it, and nothing left too long to bridge
  const base = [box("a", 10, 10, 20, { at: [-20, 0, 0] }), box("b", 10, 10, 20, { at: [20, 0, 0], op: "join", targets: ["a"] }), box("beam", 50, 10, 5, { at: [0, 0, 20], op: "join", targets: ["a"] })];
  const t = await build(base), b = one("a beam across two posts", spots(t, ["a"]), "bridge", 30);
  check("  with walls to go under it", b?.fix?.kind === "rib" && b.fix.at.length === 2 && b.fix.at.every((p) => near(p[2], 20) && Math.abs(p[1]) < 1e-6) && near(b.fix.at[1][0] - b.fix.at[0][0], 10), JSON.stringify(b?.fix));
  if (b?.fix?.kind === "rib") {
    const t2 = await build([...base, { id: "r", name: "R", type: "printAid", kind: "rib", face: b.fix.face, size: String(b.fix.size), at: b.fix.at, along: b.fix.along }]);
    const w = b.fix.size;
    check("  two walls, the width of the beam", !t2.problems.length && near(t2.volume("a") - t.volume("a"), 2 * w * 10 * 20, 1e-6), `${t2.volume("a") - t.volume("a")} ${t2.problems.join(";")}`);
    check("  and nothing left to bridge", !spots(t2, ["a"]).length, say(spots(t2, ["a"])));
  }
  const short = spots(await build([box("a", 10, 10, 20, { at: [-10, 0, 0] }), box("b", 10, 10, 20, { at: [8, 0, 0], op: "join", targets: ["a"] }), box("beam", 28, 10, 5, { at: [-1, 0, 20], op: "join", targets: ["a"] })]), ["a"]);
  check("eight across bridges by itself", !short.length, say(short));
}
{
  // roofs closed in all round are bridged the short way
  one("the roof of a tunnel's room", spots(await build([box("b", 60, 40, 30), box("c", 24, 16, 12, { at: [0, 0, 8], op: "cut", targets: ["b"] })]), ["b"]), "bridge", 16);
  one("a round room", spots(await build([box("b", 40, 40, 30), cylinder("c", 20, 12, { at: [0, 0, 8], op: "cut", targets: ["b"] })]), ["b"]), "bridge", 20, 2e-4);
}
{
  // a head's seat turned down: a ring with a hole up through its middle
  one("a ring round a hole", spots(await build([box("b", 40, 40, 20), cylinder("h", 5, 20, { op: "cut", targets: ["b"] }), cylinder("k", 10, 6, { op: "cut", targets: ["b"] })]), ["b"]), "ledge", 2.5, 1e-3);
}
{
  // hanging from above by a neck: no wall at its own level
  const t = await build([box("p", 6, 6, 30, { at: [-20, 0, 0] }), box("arm", 26, 6, 4, { at: [-10, 0, 26], op: "join", targets: ["p"] }), box("blk", 12, 12, 8, { at: [6, 0, 18], op: "join", targets: ["p"] })]);
  const l = spots(t, ["p"]);
  check("a block hung from an arm starts in the air", l.some((i) => i.kind === "ceiling" && near(i.size, 12) && near(i.point[2], 18)), say(l));
}
{
  // small things: a Ø1 pin and a Ø1 hole; a Ø2 pin and hole are fine; a sideways hole and its roof
  const pin = (d: number) => [box("b", 20, 20, 5), cylinder("p", d, 8, { at: [5, 0, 5], op: "join", targets: ["b"] })], hole = (d: number) => [box("b", 20, 20, 5), cylinder("h", d, 5, { at: [5, 0, 0], op: "cut", targets: ["b"] })];
  const p = one("a thin pin", spots(await build(pin(1)), ["b"]), "pin", 1); check("  and how tall", near(p?.along ?? 0, 8), String(p?.along));
  one("a tiny hole", spots(await build(hole(1)), ["b"]), "tiny", 1);
  check("Ø2 is fine for both", !spots(await build(pin(2)), ["b"]).length && !spots(await build(hole(2)), ["b"]).length, say([...spots(await build(pin(2)), ["b"]), ...spots(await build(hole(2)), ["b"])]));
  one("a sideways hole", spots(await build([box("b", 30, 20, 20), { ...cylinder("h", 8, 40, { op: "cut", targets: ["b"] }), plane: { origin: [0, 20, 10], xDir: [1, 0, 0], normal: [0, -1, 0] } }]), ["b"]), "hole", 8);
}
