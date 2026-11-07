// What an edit costs: bodies it doesn't touch are handed back as the very same mesh, so the worker sends a stub and the
// view keeps what it drew; only what changed is copied, sent and drawn again.
import { check, box } from "./lib";
import { Engine } from "../src/kernel/engine";
import { newDoc } from "../src/core/types";

const eng = new Engine();
const doc = newDoc("rebuild");
doc.features.push(box("a", 20, 20, 10), box("b", 10, 10, 10, { at: [40, 0, 0] }));
const r1 = await eng.evaluate(doc);
const m1 = new Map(r1.bodies.map((b) => [b.id, b]));
// move the second box only
doc.features[1] = box("b", 10, 10, 10, { at: [45, 0, 0] });
const r2 = await eng.evaluate(doc);
const m2 = new Map(r2.bodies.map((b) => [b.id, b]));
check("an edit hands back the untouched body's mesh as the same object", m2.get("a") === m1.get("a"));
check("…and the edited body's as a new one", !!m2.get("b") && m2.get("b") !== m1.get("b") && m2.get("b")!.bbox[0][0] > m1.get("b")!.bbox[0][0]);
// the same document again: nothing new at all
const r3 = await eng.evaluate(doc);
check("evaluating again with no change hands back every mesh unchanged", r3.bodies.every((b) => b === m2.get(b.id)));
// a body that goes away is forgotten, and coming back makes a fresh mesh object for it
doc.features.pop();
const r4 = await eng.evaluate(doc);
check("a removed body drops out", r4.bodies.length === 1 && r4.bodies[0] === m2.get("a"));
