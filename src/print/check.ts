// What could go wrong when a part is printed, how badly, what to say about it and what to do. One set of rules for the
// Print check and for the look before an export, so the two can't disagree. Everything it goes by is handed in (the
// kernel's answers and the triangles), and nothing here draws, so all of it can be tested in Node.
//
// The limits are what slicer makers and print shops publish for an ordinary 0.4 mm nozzle; docs/printing.md lists
// where each is from. Three levels: `fix` (it won't come out as drawn), `watch` (it prints, but weak or ugly) and
// `nice` (would be a little better). What's fine isn't mentioned, only counted.
import type { BodyMesh } from "../kernel/engine";
import type { Clearance } from "../kernel/client";
import type { PrintIssue } from "../kernel/printspots";
import type { LeftAlone, Vec3 } from "../core/types";
import { fmt, trimNum, type Units } from "../core/expr";
import { gapLimit, type ThinSpot } from "../view/thin";
import { hangs, isFaceted } from "./facets";
import { analyze, type PrintStats } from "../view/print";

export type Level = "fix" | "watch" | "nice";
/** the small drawing on a finding's card (src/ui/printpictures.ts) */
export type Picture = "shelf" | "bridge" | "air" | "hole" | "round" | "slope" | "thin" | "sheet" | "gap" | "fused" | "pin" | "tiny" | "solid" | "touching" | "overlap" | "bed" | "floating" | "foot" | "tall" | "roll" | "text" | "small" | "load" | "corner";

/** what a finding's button does; the panel carries it out */
export type Fix =
  | { do: "spot"; issue: PrintIssue; label: string }
  /** every spot of a kind at once */
  | { do: "spots"; issues: PrintIssue[]; label: string }
  | { do: "thicken"; spot: ThinSpot; by: number; label: string }
  | { do: "join"; a: string; b: string; label: string }
  | { do: "drop"; body: string; label: string }
  | { do: "cut"; body: string; label: string }
  | { do: "inches"; bodies: string[]; label: string }
  | { do: "text"; feature: string; depth: number; label: string }
  | { do: "edit"; feature: string; label: string }
  | { do: "turnForLoads"; body: string; label: string };

export interface Finding {
  kind: string;
  level: Level;
  title: string;
  /** one short line under the title in the list */
  line: string;
  /** one or two plain sentences, on its card */
  why: string;
  picture: Picture;
  body: string | null;
  /** where on the part (its pin goes there) */
  at: Vec3 | null;
  /** the faces to light up */
  faces: { body: string; index: number }[];
  /** a thin wall or a narrow gap: its triangles light up, not whole faces */
  spot?: ThinSpot;
  /** others like it, not as bad */
  also?: ThinSpot[];
  /** facets that light up, on a part kept as a mesh */
  tris?: { body: string; list: number[] };
  /** seen best from underneath */
  below?: boolean;
  /** the size it's told apart by when it has been left as it is */
  size: number;
  fixes: Fix[];
  /** what leaving it is called, when that's a sensible thing to do */
  leave: string | null;
}
export interface Passed { key: Check; title: string }
export type Check = "solid" | "bed" | "stands" | "hangs" | "walls" | "gaps" | "details" | "text" | "loads";

/** what's known about the part */
export interface Facts {
  meshes: BodyMesh[];
  name(id: string): string;
  /** null, here and below: the kernel couldn't say, and the check is left out */
  solid: { id: string; open: boolean; invalid: boolean; touching: Vec3[] }[] | null;
  overlaps: { a: string; b: string; volume: number }[] | null;
  /** bodies closer together than `rules.apart` */
  close: Clearance[] | null;
  /** (bodies kept as a mesh aren't asked about: `isFaceted`) */
  spots: PrintIssue[] | null;
  thin: ThinSpot[] | null;
  texts: { id: string; name: string; size: number; depth: number; op: string }[];
  loads: { body: string; name: string; at: Vec3; fit: "along" | "angle" | "across"; why: string }[];
  /** bodies whose rounds came from fillet steps, so they can be made bevels underneath */
  rounds(body: string): boolean;
}
export interface Rules {
  nozzle: number;
  layer: number;
  /** the steepest overhang the printer manages, degrees from upright */
  steep: number;
  /** the longest bridge it gets across without help, mm */
  bridge: number;
  bed: [number, number, number];
  /** how far apart bodies must be to come off the bed as separate parts, mm */
  apart: number;
  units: Units;
}

/** how far apart parts printed together have to be: 0.3 mm frees a hinge on a 0.4 mm nozzle (Prusa, MIT CBA) */
export const apartFor = (nozzle: number) => Math.max(0.3, +(nozzle * 0.75).toFixed(2));
/** two lines: what a wall needs to hold together */
export const twoLines = (nozzle: number) => +(nozzle * 2).toFixed(2);

const RANK: Record<Level, number> = { fix: 0, watch: 1, nice: 2 };
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

export function checkPrint(f: Facts, r: Rules): { findings: Finding[]; passed: Passed[] } {
  const out: Finding[] = [], passed: Passed[] = [], u = r.units, many = f.meshes.length > 1;
  const mm = (v: number, d?: number) => fmt(v, u, d ?? (u === "in" ? 3 : v < 1 ? 2 : v < 10 ? 1 : 0));
  const area = (a: number) => (u === "in" ? `${trimNum(a / 645.16, 2)} in²` : `${trimNum(a, a < 10 ? 1 : 0)} mm²`);
  const of = (id: string, what: string) => (many ? `${f.name(id)}: ${what}` : what);
  const mesh = (id: string) => f.meshes.find((m) => m.id === id);
  const mid = (m: BodyMesh): Vec3 => [0, 1, 2].map((k) => (m.bbox[0][k] + m.bbox[1][k]) / 2) as Vec3;
  const add = (x: Partial<Finding> & Pick<Finding, "kind" | "level" | "title" | "line" | "why" | "picture">) =>
    out.push({ body: null, at: null, faces: [], size: 0, fixes: [], leave: null, ...x });
  /** a check is passed when it was made and found nothing to fix or watch */
  const done = (key: Check, title: string, from: number) => { if (!out.slice(from).some((x) => x.level !== "nice")) passed.push({ key, title }); };
  if (!f.meshes.length) return { findings: out, passed };

  // ---- closed solids, and bodies that share space
  if (f.solid) {
    const from = out.length;
    for (const s of f.solid) {
      const m = mesh(s.id); if (!m) continue;
      if (s.open || s.invalid) add({
        kind: "solid", level: "fix", picture: "solid", body: s.id, at: mid(m), title: of(s.id, "Not a closed solid"), line: "Its surface has gaps in it",
        why: "A slicer can't tell inside from outside here, and may leave parts of it out. Undo to before it happened, or change the last step a little.",
      });
      if (s.touching.length) add({
        kind: "touching", level: "fix", picture: "touching", body: s.id, at: s.touching[0], title: of(s.id, "Only just touching"), line: s.touching.length === 1 ? "Held on along a line, with no thickness" : `${plural(s.touching.length, "place")} held on along a line`,
        why: "The part meets itself along a line with nothing behind it, so it comes apart there. Overlap the two sides a little, or cut right through.",
      });
    }
    for (const o of f.overlaps ?? []) {
      if (o.volume >= 0 && o.volume < 0.01) continue; const m = mesh(o.b);
      add({
        kind: "overlap", level: "watch", picture: "overlap", body: o.b, at: m ? mid(m) : null, title: "Bodies overlap", line: `${f.name(o.a)} and ${f.name(o.b)}`, size: o.volume,
        why: `They share ${o.volume < 0 ? "some" : u === "in" ? `${trimNum(o.volume / 16387.064, 4)} in³ of` : `${trimNum(o.volume, o.volume < 10 ? 2 : 0)} mm³ of`} space, so they print as one piece. Join them if that's what you want. If not, move them apart.`,
        fixes: [{ do: "join", a: o.a, b: o.b, label: "Join them" }], leave: "It's meant to be",
      });
    }
    done("solid", many ? "Closed solids, none overlapping" : "A closed solid", from);
  }

  // ---- the bed: does it fit, and is there anything to stand on
  {
    const from = out.length, [bx, by, bz] = r.bed;
    for (const m of f.meshes) {
      const [w, d, h] = [0, 1, 2].map((k) => m.bbox[1][k] - m.bbox[0][k]);
      const flat = (w <= bx + 1e-6 && d <= by + 1e-6) || (w <= by + 1e-6 && d <= bx + 1e-6);
      if (!flat || h > bz + 1e-6) add({
        kind: "bed", level: "fix", picture: "bed", body: m.id, at: mid(m), title: of(m.id, h > bz + 1e-6 && flat ? "Taller than the printer" : "Bigger than the bed"), size: Math.max(w, d, h),
        line: h > bz + 1e-6 && flat ? `${mm(h)} tall, the printer goes to ${mm(bz)}` : `${mm(w, u === "in" ? 1 : 0)} × ${mm(d, u === "in" ? 1 : 0)}, the bed is ${mm(bx, u === "in" ? 1 : 0)} × ${mm(by, u === "in" ? 1 : 0)}`,
        why: "It doesn't fit the printer you've picked. Cut it in two, with pins or dovetails to put it back together, or pick another printer under Change.",
        fixes: [{ do: "cut", body: m.id, label: "Cut it to fit" }],
      });
    }
    const all = f.meshes.map((m) => m.bbox).reduce((a, b) => [[0, 1, 2].map((k) => Math.min(a[0][k], b[0][k])), [0, 1, 2].map((k) => Math.max(a[1][k], b[1][k]))] as [Vec3, Vec3]);
    const dims = [0, 1, 2].map((k) => all[1][k] - all[0][k]), big = Math.max(...dims);
    if (big < 6) add({
      kind: "small", level: "watch", picture: "small", at: [0, 1, 2].map((k) => (all[0][k] + all[1][k]) / 2) as Vec3, title: "Very small", line: `${mm(big, 2)} across`, size: big,
      why: "The whole part is smaller than a pea. If it was drawn in inches, it's 25.4 times too small.", fixes: [{ do: "inches", bodies: f.meshes.map((m) => m.id), label: "It was in inches: scale it" }], leave: "It's meant to be",
    });
    done("bed", `Fits the ${trimNum(bx, 0)} × ${trimNum(by, 0)} × ${trimNum(bz, 0)} mm printer`, from);
  }
  const floating = new Set<string>();
  {
    const from = out.length, floor = Math.min(...f.meshes.map((m) => m.bbox[0][2]));
    // what stands on the bed, and what rests on that
    const held = new Set(f.meshes.filter((m) => m.bbox[0][2] < floor + r.layer).map((m) => m.id));
    for (let more = true; more;) {
      more = false;
      for (const c of f.close ?? []) if (c.overlap || c.distance < 0.05) for (const [a, b] of [[c.a, c.b], [c.b, c.a]]) if (held.has(a) && !held.has(b)) { held.add(b); more = true; }
    }
    for (const m of f.meshes) {
      const up = m.bbox[0][2] - floor;
      if (!held.has(m.id)) {
        floating.add(m.id);
        add({
          kind: "floating", level: "fix", picture: "floating", body: m.id, at: [...mid(m).slice(0, 2), m.bbox[0][2]] as unknown as Vec3, title: `${f.name(m.id)} starts in mid-air`, line: `${mm(up)} above the bed, nothing under it`, size: up, below: true,
          why: "Every body has to start on the bed or on something that's already printed. Set this one down, or join it to what holds it.", fixes: [{ do: "drop", body: m.id, label: "Set it on the bed" }], leave: "Leave it, I'll use supports",
        });
        continue;
      }
      if (up > r.layer) continue;
      const s = footOf(m, floor, r.steep), h = m.bbox[1][2] - m.bbox[0][2], at = s.at;
      if (h < 2) continue;                                                        // (a flat thing can't fall over)
      if (s.area < 1) add({
        kind: "roll", level: "fix", picture: "roll", body: m.id, at, title: of(m.id, "Nothing flat to stand on"), line: s.area < 0.05 ? "Touches the bed along a line or at a point" : `Only ${area(s.area)} touches the bed`, below: true,
        why: "The first layer is what holds a print down, and here there's hardly one: it comes loose or rolls. Turn it onto a flat side, or cut a small flat to stand it on.", leave: "Leave it, I'll use supports",
      });
      else if (h > 12 * s.width) add({
        kind: "tall", level: "watch", picture: "tall", body: m.id, at, title: of(m.id, "Tall and thin"), line: `${mm(h, 0)} tall on a foot ${mm(s.width)} wide`, size: h, below: true,
        why: "The nozzle pushes a tall thin part about as it prints, so the top comes out rough or the whole thing snaps off. Lay it down, or give it a brim in the slicer.", leave: "Leave it, I'll use a brim",
      });
      else if (s.area < 0.06 * s.box && h > 10) add({
        kind: "foot", level: "watch", picture: "foot", body: m.id, at, title: of(m.id, "Small foot"), line: `Stands on ${area(s.area)}, may come loose`, size: s.area, below: true,
        why: `Only ${area(s.area)} of it touches the bed, for a part ${mm(Math.max(m.bbox[1][0] - m.bbox[0][0], m.bbox[1][1] - m.bbox[0][1]), 0)} across. Turn it onto a bigger side, or give it a brim in the slicer.`, leave: "Leave it, I'll use a brim",
      });
      else if (s.long > 150 && s.area > 2000) add({
        kind: "corner", level: "nice", picture: "corner", body: m.id, at, title: of(m.id, "Corners may lift"), line: `${mm(s.long, 0)} long and flat on the bed`, size: s.long, below: true,
        why: "Plastic shrinks as it cools, and pulls the corners of a long flat part up off the bed. Round corners and a brim help; PLA lifts least.",
      });
    }
    done("stands", "Stands flat on the bed", from);
  }

  // ---- what hangs in the air
  if (f.spots) {
    const from = out.length, line = r.nozzle * 1.125, details = f.spots.filter((s) => s.kind === "pin" || s.kind === "tiny"), ground = Math.min(...f.meshes.map((m) => m.bbox[0][2]));
    for (const m of f.meshes) {
      if (!isFaceted(m) || floating.has(m.id)) continue; const l = hangs(m, ground, r.steep); if (!l.length) continue;
      const total = l.reduce((a, x) => a + x.area, 0), bad = l.some((x) => x.flat && x.across > 10);
      add({
        kind: "over", level: bad ? "fix" : "watch", picture: bad ? "shelf" : "round", body: m.id, at: l[0].at, tris: { body: m.id, list: l.flatMap((x) => x.tris) }, size: total, below: true, title: of(m.id, bad ? "Hangs in the air" : "Leans out too far"),
        line: `${area(total)}${l.length > 1 ? ` in ${l.length} places` : ""}, steeper than ${r.steep}°`,
        why: `Each layer has to land mostly on the one below it. What's lit up leans out more than your printer manages${bad ? ", and part of it is level, with nothing under it," : ""} and droops. Turn the part, or use supports there.`, leave: "Leave it, I'll use supports",
      });
    }
    for (const s of f.spots) {
      if (floating.has(s.body)) continue;                                          // (all of it hangs: said above)
      const at = { body: s.body, at: s.point, faces: s.faces.map((index) => ({ body: s.body, index })), size: s.size, below: true, leave: "Leave it, I'll use supports" as string | null };
      const lean = s.lean ?? 90, sloped = lean < 85;
      const one = (label: string): Fix[] => (s.fix && s.fix.kind !== "orient" ? [{ do: "spot", issue: s, label }] : []);
      if (s.kind === "ledge") {
        if (s.size <= 2 * line) continue;                                          // (two lines hold on by themselves: Hydra Research)
        add({
          kind: "ledge", level: s.size > 5 ? "fix" : "watch", picture: sloped ? "slope" : "shelf", title: of(s.body, sloped ? "Slopes too far out" : s.size >= 10 ? "Shelf hangs in the air" : "Ledge hangs over"),
          line: sloped ? `Leans ${Math.round(lean)}°, your printer manages ${r.steep}°` : `${mm(s.size)} out, nothing below it`,
          why: sloped ? `Each layer has to land mostly on the one below it. This leans ${Math.round(lean)}° from upright, so the edges of its layers curl and droop.`
            : s.size > 5 ? `Plastic can't be printed onto air. This sticks out ${mm(s.size)} with nothing below it, so it droops.` : `This sticks out ${mm(s.size)} with nothing below it. It prints, with a rough, sagging underside.`,
          fixes: one(sloped ? "Fill underneath" : "Fill underneath at 45°"), ...at,
        });
      } else if (s.kind === "bridge") {
        if (s.size <= r.bridge + 1e-6) continue;                                   // (10 mm unless it's been tried: Hydra Research, Hubs)
        const n = s.fix?.kind === "pillar" || s.fix?.kind === "rib" ? s.fix.at.length : 0;
        add({
          kind: "bridge", level: s.size > 30 ? "fix" : "watch", picture: "bridge", title: of(s.body, "Long bridge"), line: `${mm(s.size)} from wall to wall`,
          why: `A printer can string plastic across a gap: up to about ${mm(10)} comes out clean. At ${mm(s.size)} it ${s.size > 30 ? "falls into the gap" : "sags in the middle"}.`,
          fixes: one(s.fix?.kind === "rib" ? (n === 1 ? "Add a thin wall to snap off" : `Add ${n} thin walls to snap off`) : n === 1 ? "Add a pillar under it" : n ? `Add ${n} pillars under it` : "Fill underneath"), ...at,
        });
      } else if (s.kind === "ceiling") add({
        kind: "ceiling", level: "fix", picture: "air", title: of(s.body, "Starts in mid-air"), line: `A flat face ${mm(s.size)} across, held by nothing`,
        why: "No wall reaches this face, so its first layer falls to the bed. It needs a slope or a post growing up to it, or the part turned over.", fixes: one("Build a slope up to it"), ...at,
      });
      else if (s.kind === "hole") {
        if (s.size < 6) continue;                                                  // (small ones close over by themselves)
        add({
          kind: "hole", level: s.size > 20 ? "fix" : "watch", picture: "hole", title: of(s.body, "Sideways hole"), line: `Ø${mm(s.size)}, its round top ${s.size > 20 ? "caves in" : "sags a little"}`,
          why: `The top of a sideways hole is printed over thin air. ${s.size > 20 ? "At this size it caves in." : "At this size it comes out a little flat."} A pointed top holds itself up, and a rod still fits it.`, fixes: one("Give it a pointed top"), ...at,
        });
      } else if (s.kind === "curved" || s.kind === "roundEdge") {
        const steps = f.rounds(s.body), edge = s.kind === "roundEdge" || steps;
        add({
          kind: s.kind, level: "watch", picture: "round", title: of(s.body, edge ? "Rounded underneath" : "Curves away underneath"), line: edge ? "The first layers flare out over nothing" : "Its lower part leans out too far",
          why: `A round that starts at the bed begins almost flat, so its first layers hang in the air and droop.${steps ? " A bevel the same size, at 45°, prints clean." : " Bevel it instead, or turn the part so it faces up."}`,
          fixes: steps ? [{ do: "spot", issue: { ...s, fix: { kind: "chamferRounds" } }, label: "Bevel them instead" }] : [], ...at,
        });
      } else if (s.kind === "foot") add({
        kind: "squash", level: "nice", picture: "foot", title: of(s.body, "First layer squashes out"), line: "A small bevel keeps the edge true",
        why: `The first layer is pressed wide so that it sticks, which leaves a lip round the bottom. A ${mm(s.size)} bevel hides it, and helps the part come off the bed.`, fixes: one("Bevel the bottom edge"), ...at, leave: null,
      });
    }
    done("hangs", "Nothing hangs in the air", from);

    const small = out.length;
    for (const s of details) {
      const at = { body: s.body, at: s.point, faces: s.faces.map((index) => ({ body: s.body, index })), size: s.size, leave: "It's meant to be" };
      if (s.kind === "pin") {
        if (s.size >= 4 * line) continue;                                          // (four lines: Hydra Research; Hubs says 3 mm)
        add({
          kind: "pin", level: s.size < 2 * line ? "fix" : "watch", picture: "pin", title: of(s.body, "Thin pin"), line: `Ø${mm(s.size)}${s.along ? `, ${mm(s.along)} long` : ""}, snaps easily`,
          why: `A pin this thin is a single line going round and round, with no time to cool. Under ${mm(4 * line)} it bends or snaps off. Make it thicker, or use a nail or a bit of filament instead.`, ...at,
        });
      } else {
        if (s.size >= 2) continue;                                                 // (Hubs)
        add({
          kind: "tiny", level: s.size < 0.8 ? "fix" : "watch", picture: "tiny", title: of(s.body, "Tiny hole"), line: `Ø${mm(s.size)}, ${s.size < 0.8 ? "closes up" : "may close up"}`,
          why: "Printed holes come out a little small, and the smallest close up. Draw it 2 mm or more, or drill it once it's printed.", ...at,
        });
      }
    }
    done("details", "No detail too small to print", small);
  }

  // ---- walls and gaps
  if (f.thin) {
    const from = out.length, two = twoLines(r.nozzle);
    for (const t of f.thin) {
      if (t.kind === "gap") continue;
      const sheet = t.kind === "sheet", layers = t.across / r.layer, bad = sheet ? layers < 0.99 : t.across < r.nozzle * 0.98, by = +((sheet ? Math.max(3 * r.layer, 0.6) : two) - t.size).toFixed(2);
      add({
        kind: sheet ? "sheet" : "wall", level: bad ? "fix" : "watch", picture: sheet ? "sheet" : "thin", body: t.body, at: t.at, spot: t, faces: [], size: t.size, below: sheet && t.normal[2] < 0,
        title: of(t.body, sheet ? "Thin floor or roof" : "Thin wall"),
        line: sheet ? (bad ? `${mm(t.size, 2)}: less than one layer` : `${mm(t.size, 2)}: ${plural(Math.max(1, Math.round(layers)), "layer")} thick`) : bad ? `${mm(t.size, 2)}: thinner than the nozzle` : `${mm(t.size, 2)}: one line wide, snaps easily`,
        why: sheet ? `The printer builds in ${trimNum(r.layer, 2)} mm layers. ${bad ? "This is thinner than one, so it's left out." : "With fewer than three, light and water get through and it tears."}`
          : bad ? `The nozzle draws lines ${trimNum(r.nozzle, 2)} mm wide. A wall thinner than one is left out, or comes out fatter than you drew it.` : `The nozzle draws lines ${trimNum(r.nozzle, 2)} mm wide, so this wall is a single line with nothing beside it to hold on to. Two lines, ${trimNum(two, 2)} mm, are many times stronger.`,
        fixes: by > 0.01 && mesh(t.body)?.faceTypes[t.face] === "PLANE" ? [{ do: "thicken", spot: t, by, label: `Thicken it to ${mm(t.size + by, 2)}` }] : [], leave: "It's meant to be",
      });
    }
    done("walls", `Walls at least two lines thick (${trimNum(two, 2)} mm)`, from);
  }
  {
    const from = out.length, least = gapLimit(r.nozzle);
    for (const t of f.thin ?? []) if (t.kind === "gap") add({
      kind: "gap", level: "fix", picture: "gap", body: t.body, at: t.at, spot: t, size: t.size, title: of(t.body, "Gap closes up"), line: `${mm(t.size, 2)} wide, prints shut`,
      why: `Lines spread a little as they're laid down. A gap under ${trimNum(least, 2)} mm fills in and the two sides stick together. Make it wider, or close it.`, leave: "It's meant to be",
    });
    for (const c of f.close ?? []) {
      if (c.overlap) continue;                                                     // (said above, with what they share)
      const at = [0, 1, 2].map((k) => (c.pa[k] + c.pb[k]) / 2) as Vec3, touch = c.distance < 1e-3;
      add({
        kind: "fuse", level: "watch", picture: "fused", body: c.a, at, faces: [...c.facesA.map((index) => ({ body: c.a, index })), ...c.facesB.map((index) => ({ body: c.b, index }))], size: c.distance,
        title: touch ? "Bodies touch" : "Bodies will stick together", line: `${f.name(c.a)} and ${f.name(c.b)}${touch ? "" : `, ${mm(c.distance, 2)} apart`}`,
        why: touch ? "They touch, so they print as one piece. Join them if that's what you want. If one should move, leave a gap." : `Parts that should come off the bed separate, or move, need about ${trimNum(r.apart, 2)} mm between them. These are closer, so they fuse.`,
        fixes: touch ? [{ do: "join", a: c.a, b: c.b, label: "Join them" }] : [], leave: "It's meant to be",
      });
    }
    if (f.thin && f.close) done("gaps", many ? `Gaps open enough, bodies ${trimNum(r.apart, 2)} mm apart` : "Gaps open enough", from);
  }

  // ---- words on the part
  if (f.texts.length) {
    const from = out.length;
    for (const t of f.texts) {
      const at = { size: Math.min(t.size, t.depth), leave: "It's meant to be" }, cut = t.op === "cut";
      if (t.depth < (cut ? 0.5 : 0.4)) add({
        kind: "textDepth", level: "watch", picture: "text", title: "Text too shallow", line: `${t.name}: ${mm(t.depth, 2)} ${cut ? "deep" : "high"}`,
        why: `That's ${plural(Math.max(1, Math.round(t.depth / r.layer)), "layer")}, easily lost in the surface. 0.6 mm reads well.`, fixes: [{ do: "text", feature: t.id, depth: 0.6, label: `Make it ${mm(0.6, 2)}` }], ...at,
      });
      if (t.size < 10 * r.nozzle * 0.75) add({
        kind: "textSize", level: "watch", picture: "text", title: "Letters too small", line: `${t.name}: ${mm(t.size, 1)} tall`,
        why: `At this size the strokes are thinner than the ${trimNum(r.nozzle, 2)} mm line the nozzle draws. Go to ${mm(5)} or more, in bold, or fit a smaller nozzle.`, fixes: [{ do: "edit", feature: t.id, label: "Change the text" }], ...at,
      });
    }
    done("text", "Text big enough to read", from);
  }

  // ---- how it's used, against its layers
  if (f.loads.length) {
    const from = out.length;
    for (const l of f.loads) if (l.fit !== "along") add({
      kind: "load", level: l.fit === "across" ? "fix" : "watch", picture: "load", body: l.body, at: l.at, title: l.fit === "across" ? "Weak the way it's used" : "Could be stronger", line: l.name, why: l.why,
      fixes: [{ do: "turnForLoads", body: l.body, label: "Turn it the strong way" }], leave: "It's strong enough",
    });
    done("loads", "Strong the way it's used", from);
  }

  // worst first; the same sort of thing keeps the order it was found in, biggest first
  const order = out.map((x, i) => ({ x, i })).sort((a, b) => RANK[a.x.level] - RANK[b.x.level] || a.i - b.i).map((q) => q.x);
  return { findings: together(order, u), passed };
}

/** a row of holes is one thing to fix, not ten */
function together(list: Finding[], u: Units): Finding[] {
  const out: Finding[] = [], seen = new Map<string, Finding>();
  for (const f of list) {
    // (walls and gaps come thinnest first: the thinnest speaks for the rest)
    const thin = !!f.spot, alike = thin ? `${f.kind}|${f.level}|${f.body}` : ["hole", "tiny", "pin", "ledge", "roundEdge", "curved"].includes(f.kind) ? `${f.kind}|${f.level}|${f.body}|${f.size.toFixed(f.kind === "ledge" ? 1 : 2)}` : "";
    const was = alike ? seen.get(alike) : undefined;
    if (!was) { out.push(f); if (alike) seen.set(alike, f); continue; }
    was.faces.push(...f.faces); if (thin) (was.also ??= []).push(f.spot!);
    const issues = [...was.fixes, ...f.fixes].flatMap((x) => (x.do === "spot" ? [x.issue] : x.do === "spots" ? x.issues : []));
    const n = (was as Finding & { count?: number }).count = ((was as Finding & { count?: number }).count ?? 1) + 1;
    if (issues.length > 1) was.fixes = [{ do: "spots", issues, label: was.fixes[0].label.replace("Give it a pointed top", "Give them pointed tops").replace(/ under it$/, " under them") }];
    was.title = was.title.replace(/( × \d+)?$/, ` × ${n}`);
  }
  void u;
  return out;
}

/** What a body stands on: how much of it, its narrower and longer way across, how big the body is over it, and where. */
export function footOf(m: BodyMesh, floor: number, steep: number): { area: number; width: number; long: number; box: number; at: Vec3 } {
  const v = m.vertices, ix = m.triangles, near = floor + 0.02, pts: [number, number][] = [];
  let area = 0, cx = 0, cy = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    if (v[a + 2] > near || v[b + 2] > near || v[c + 2] > near) continue;
    const w = Math.abs((v[b] - v[a]) * (v[c + 1] - v[a + 1]) - (v[b + 1] - v[a + 1]) * (v[c] - v[a])) / 2;
    area += w; cx += w * (v[a] + v[b] + v[c]) / 3; cy += w * (v[a + 1] + v[b + 1] + v[c + 1]) / 3;
    pts.push([v[a], v[a + 1]], [v[b], v[b + 1]], [v[c], v[c + 1]]);
  }
  const box = (m.bbox[1][0] - m.bbox[0][0]) * (m.bbox[1][1] - m.bbox[0][1]);
  if (!pts.length || area < 1e-9) {
    // (on a point or a line: where the lowest corners are)
    let x = 0, y = 0, n = 0; for (let i = 0; i < v.length; i += 3) if (v[i + 2] < floor + 0.05) { x += v[i]; y += v[i + 1]; n++; }
    return { area: 0, width: 0, long: 0, box, at: [n ? x / n : (m.bbox[0][0] + m.bbox[1][0]) / 2, n ? y / n : (m.bbox[0][1] + m.bbox[1][1]) / 2, floor] };
  }
  let width = Infinity, long = 0;
  for (let k = 0; k < 36; k++) {
    const ux = Math.cos((k * Math.PI) / 36), uy = Math.sin((k * Math.PI) / 36);
    let lo = Infinity, hi = -Infinity; for (const [x, y] of pts) { const d = x * ux + y * uy; if (d < lo) lo = d; if (d > hi) hi = d; }
    width = Math.min(width, hi - lo); long = Math.max(long, hi - lo);
  }
  void steep;
  return { area, width, long, box, at: [cx / area, cy / area, floor] };
}

export const leaveIt = (f: Finding): LeftAlone => ({ kind: f.kind, body: f.body, p: (f.at ?? [0, 0, 0]).map((x) => +x.toFixed(2)) as Vec3, size: +f.size.toFixed(3) });
export const isLeft = (f: Finding, list: LeftAlone[] | undefined): boolean => (list ?? []).some((l) =>
  l.kind === f.kind && l.body === f.body && Math.hypot(...(f.at ?? [0, 0, 0]).map((x, k) => x - l.p[k])) < 1 + 0.1 * f.size && Math.abs(l.size - f.size) <= 0.02 + 0.1 * f.size);

/** what there is to put right, in a few words */
export function verdict(open: Finding[]): string {
  const fix = open.filter((f) => f.level === "fix").length, watch = open.filter((f) => f.level === "watch").length;
  if (fix) return fix === 1 ? "1 thing to fix first" : `${fix} things to fix first`;
  if (watch) return watch === 1 ? "Prints, with one thing to know" : `Prints, with ${watch} things to know`;
  return "Ready to print";
}
/** how much trouble a way up is: what has to be fixed counts three times what's worth knowing */
export const trouble = (open: Finding[]) => open.reduce((n, f) => n + (f.level === "fix" ? 3 : f.level === "watch" ? 1 : 0), 0);

export type { PrintStats };
export { analyze };
