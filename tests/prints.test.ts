// Printed versions (core/prints.ts): each STL / 3MF export keeps the part as it was. A big string the snapshots share
// (an imported file's data) is kept once; the same part exported twice is one version; old ones go past the limit.
import { check } from "./lib";
import { newDoc } from "../src/core/types";
import { KEEP_PRINTS, recordPrint, stepsOf, tidyBlobs, unpackSnapshot } from "../src/core/prints";

const doc = newDoc("bracket");
const big = "x".repeat(50_000);
doc.features.push({ id: "imp", name: "Import", type: "import", format: "step", fileName: "a.step", data: big } as any);
doc.params = [{ name: "w", expr: "20" }];
const v1 = recordPrint(doc, { at: 1, format: "3mf", note: "", bodies: ["Body 1"] });
check("prints: an export is kept, newest first", doc.prints?.length === 1 && doc.prints[0] === v1);
check("prints: the import's data is kept once, by its hash, not in the snapshot", !v1.snap.includes(big) && Object.keys(doc.printBlobs ?? {}).length === 1, `${v1.snap.length} chars`);
const back = unpackSnapshot(v1.snap, doc.printBlobs!);
check("prints: …and put back whole", (back.features[0] as any).data === big && back.params[0].expr === "20");
recordPrint(doc, { at: 2, format: "3mf", note: "", bodies: ["Body 1"] });
check("prints: the same part exported again is one version", doc.prints?.length === 1 && doc.prints[0].at === 2);
doc.params[0].expr = "25";
recordPrint(doc, { at: 3, format: "3mf", note: "", bodies: ["Body 1"] });
check("prints: a change makes a new one, both sharing the import's data", doc.prints?.length === 2 && Object.keys(doc.printBlobs ?? {}).length === 1 && unpackSnapshot(doc.prints[1].snap, doc.printBlobs!).params[0].expr === "20");
check("prints: a version's steps", stepsOf(doc.prints![0], doc.printBlobs!).length === 1);
for (let i = 0; i < KEEP_PRINTS + 5; i++) { doc.params[0].expr = `${30 + i}`; recordPrint(doc, { at: 10 + i, format: "stl", note: "", bodies: [] }); }
check(`prints: no more than ${KEEP_PRINTS} kept, the oldest gone`, doc.prints?.length === KEEP_PRINTS && doc.prints[0].at === 10 + KEEP_PRINTS + 4);
doc.features = [];
recordPrint(doc, { at: 99, format: "stl", note: "", bodies: [] });
doc.prints = doc.prints!.slice(0, 1);
tidyBlobs(doc);
check("prints: data no version uses any more is dropped", !doc.printBlobs);
