// What a printer's been found to do, and a test print's answer put to use: plain numbers, worked out by hand.
import { check, XY } from "./lib";
import { adjusts, FRESH, switchPrinter, type Fit } from "../src/core/calibration";
import { bumped, forPrinter, holeStep, resized, sizesAfter, sizesFor, trialName } from "../src/print/trial";
import { evaluate } from "../src/core/expr";
import { knownPrinter, printerName, PRINTERS } from "../src/core/printers";
import type { Trial } from "../src/core/types";

const J = (x: any) => JSON.stringify(x);

// ---------------------------------------------------------------- what an export adds
check("nothing's added until it's switched on", J(adjusts({ ...FRESH })) === J({ holes: 0, side: 0, threads: 0 }) && J(adjusts(undefined)) === J({ holes: 0, side: 0, threads: 0 }));
check("on, with one number: every hole by it, whichever way it lies", J(adjusts({ on: true, holes: "0.2" })) === J({ holes: 0.2, side: 0.2, threads: 0 }));
check("…and with both, each its own", J(adjusts({ on: true, holes: "0.1", side: "0.3", threads: "0.05" })) === J({ holes: 0.1, side: 0.3, threads: 0.05 }));
check("a hole on its side that needs nothing gets nothing", adjusts({ on: true, holes: "0.2", side: "0" }).side === 0);
check("nonsense, or a minus, is nothing; and no hole is opened by more than 2 mm", J(adjusts({ on: true, holes: "abc", side: "-1", threads: "9" })) === J({ holes: 0, side: 0, threads: 1 }) && adjusts({ on: true, holes: "12" }).holes === 2);

// ---------------------------------------------------------------- one set of numbers a printer
{
  const s: any = { printer: "a1", nozzle: "0.4", layer: "0.2", steep: "60", bridge: "30", fit: { on: true, holes: "0.1", side: "0.2", at: { fit: 5, hang: 6 } } as Fit };
  switchPrinter(s, "mk4");
  check("a printer that's new: the nozzle and layers as they were, nothing that was measured on the other", s.printer === "mk4" && s.nozzle === "0.4" && s.steep === "45" && s.bridge === "10" && !s.fit.on && !s.fit.at, J(s.fit));
  s.fit = { on: true, holes: "0.3" }; s.nozzle = "0.6";
  switchPrinter(s, "a1");
  check("back to the first: its own numbers again", s.steep === "60" && s.bridge === "30" && s.nozzle === "0.4" && s.fit.on && s.fit.holes === "0.1" && s.fit.side === "0.2" && s.fit.at.hang === 6, J(s));
  switchPrinter(s, "mk4");
  check("and the second's are still the second's", s.fit.holes === "0.3" && s.nozzle === "0.6");
  const typed: any = { printer: "a1", nozzle: "0.4", layer: "0.2", steep: "55", bridge: "10", fit: { on: true, holes: "0.25" } };
  switchPrinter(typed, "mk4");
  check("numbers typed in, not measured, go along to a new printer", typed.fit.holes === "0.25" && typed.steep === "55");
  const before = J(s); switchPrinter(s, "mk4"); check("the same one picked again changes nothing", J(s) === before);
}
{
  const some = PRINTERS.find((p) => /X1C|P1S|MK4/i.test(p.name))!;
  check("a printer with a name goes by it; a bed that's only a size by its size", !!knownPrinter(some.id, some.bed) && printerName(some.id, some.bed) === knownPrinter(some.id, some.bed) && knownPrinter("custom", [123, 77, 60]) === null && printerName("custom", [123, 77, 60]) === "123 × 77 bed", printerName("custom", [123, 77, 60]));
}

// ---------------------------------------------------------------- which sizes to try
check("a hole: as drawn and 0.1, 0.2, 0.3 wider to begin with (they print small)", J(sizesFor("hole").first) === "[0,0.1,0.2,0.3]" && sizesFor("hole").all.includes(-0.2) && sizesFor("hole").all.includes(0.5));
check("a post: as drawn and thinner (they print big)", J(sizesFor("post").first) === "[0,-0.1,-0.2,-0.3]");
check("all too tight: the next wider holes; all too loose: narrower ones", J(sizesAfter({ what: "hole", steps: [0, 0.1, 0.2, 0.3] }, true)) === "[0.4,0.5,0.6,0.7]" && J(sizesAfter({ what: "hole", steps: [0, 0.1, 0.2, 0.3] }, false)) === "[-0.4,-0.3,-0.2,-0.1]");
check("a post is the other way round", J(sizesAfter({ what: "post", steps: [0, -0.1, -0.2, -0.3] }, true)) === "[-0.7,-0.6,-0.5,-0.4]" && J(sizesAfter({ what: "post", steps: [0, -0.1, -0.2, -0.3] }, false)) === "[0.1,0.2,0.3,0.4]");
check("a thread never gets less room than none", sizesAfter({ what: "thread", steps: [0.1, 0.2] }, false).every((d) => d >= 0) && sizesAfter({ what: "thread", steps: [0.1, 0.2] }, false).includes(0));

// ---------------------------------------------------------------- the answer, on the timeline
const ctx: any = { units: "mm", vars: new Map() }, on = (features: any[], units = "mm") => ({ features, units, ctx: { ...ctx, units } }) as any;
const trial = (over: Partial<Trial> = {}): Trial => ({ at: 0, body: "b", what: "hole", dia: 5, p: [2.5, 0, 5], n: [1, 0, 0], round: { base: [0, 0, 0], axis: [0, 0, 1], r: 2.5, length: 10 } as any, steps: [0, 0.1, 0.2], adj: { holes: 0, side: 0, threads: 0 }, ...over });
{
  check("a plain number stays one; a formula keeps what it follows", bumped("5", 0.1, on([])) === "5.1" && bumped("width / 2", 0.1, on([])) === "(width / 2) + 0.1" && bumped("width / 2", -0.2, on([])) === "(width / 2) - 0.2", `${bumped("5", 0.1, on([]))} ${bumped("width / 2", 0.1, on([]))}`);
  const inch = bumped("0.25", 0.1, on([], "in")), v = evaluate(inch, { units: "in" } as any);
  check("in an inch part 0.1 mm is still 0.1 mm", Math.abs(v - (6.35 + 0.1)) < 2e-3, `${inch} = ${v}`);
  const hole = { id: "h", name: "Hole", type: "hole", plane: XY, points: [["0", "0"], ["20", "0"]], kind: "simple", fit: "exact", diameter: "5", depth: "10", through: true };
  const s = holeStep(trial(), on([hole])); check("the Hole step that drilled it is found", s?.f.id === "h" && s?.key === "diameter");
  const r = resized(trial(), 0.1, on([hole]));
  check("its size changes in that step, and the button says how many holes it's about", r.add.length === 0 && (r.change[0] as any).diameter === "5.1" && r.ask === "Make these 2 holes Ø5.1", J(r));
  check("a hole somewhere else isn't it", holeStep(trial({ round: { base: [7, 0, 0], axis: [0, 0, 1], r: 2.5, length: 10 } as any }), on([hole])) === null);
  check("nor is one of another size", holeStep(trial({ round: { base: [0, 0, 0], axis: [0, 0, 1], r: 3, length: 10 } as any }), on([hole])) === null);
  check("once the part's been turned, its step no longer says where the hole is", holeStep(trial(), on([hole, { id: "o", type: "orient" }])) === null);
  const p = resized(trial(), 0.1, on([]));
  check("a hole no step drilled gets a Push/Pull: its wall goes out by half", p.change.length === 0 && (p.add[0] as any).type === "pressPull" && (p.add[0] as any).distance === "-0.05mm" && p.ask === "Make this hole Ø5.1", J(p.add));
  const q = resized(trial({ what: "post", dia: 10 }), -0.2, on([]));
  check("a post 0.2 thinner: its side comes in by 0.1", (q.add[0] as any).distance === "-0.1mm" && /post Ø9\.8/.test(q.ask), J(q.add));
  const th = resized(trial({ what: "thread", name: "M8 × 1.25", thread: "t" }), 0.2, on([{ id: "t", type: "thread", spec: { clearance: "0.15" } }]));
  check("a thread with 0.2 more room across: 0.1 more on each side", (th.change[0] as any).spec.clearance === "0.25", J(th.change));
  check("names", trialName(trial()) === "Hole Ø5" && trialName(trial({ what: "thread", name: "M8 × 1.25" })) === "M8 × 1.25 thread" && trialName(trial(), 0.1) === "Hole Ø5.1");
}
// ---------------------------------------------------------------- the answer, for the printer
{
  const up = forPrinter(trial(), 0.2, { ...FRESH })!;
  check("a hole printed upright: upright holes from now on, switched on", up.fit.on && up.fit.holes === "0.2" && up.ask === "Do that to every hole I export", J(up.fit));
  const side = forPrinter(trial({ round: { base: [0, 0, 5], axis: [0, 1, 0], r: 2.5, length: 10 } as any }), 0.3, { ...FRESH })!;
  check("one printed on its side: only those, and upright ones stay as they were (nothing)", side.fit.side === "0.3" && adjusts(side.fit).holes === 0 && adjusts(side.fit).side === 0.3, J(side.fit));
  const more = forPrinter(trial({ adj: { holes: 0.2, side: 0.2, threads: 0 } }), 0.1, { on: true, holes: "0.2" })!;
  check("printed with 0.2 on already, and 0.1 more fits: 0.3; those on their side keep their 0.2", adjusts(more.fit).holes === 0.3 && adjusts(more.fit).side === 0.2, J(more.fit));
  const less = forPrinter(trial({ adj: { holes: 0.2, side: 0.2, threads: 0 } }), -0.3, { on: true, holes: "0.2" })!;
  check("never less than nothing", adjusts(less.fit).holes === 0);
  check("a thread: half the room on each side, on top of what it was printed with", forPrinter(trial({ what: "thread", adj: { holes: 0, side: 0, threads: 0.05 } }), 0.2, { ...FRESH })!.fit.threads === "0.15");
  check("a post has no such number", forPrinter(trial({ what: "post" }), -0.1, { ...FRESH }) === null);
}
