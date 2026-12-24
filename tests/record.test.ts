// What DadCAD writes down for a report (src/record.ts): nothing personal in it, never too much, more only when asked.
import { check } from "./lib";
const box = new Map<string, string>(); (globalThis as any).localStorage = { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => void box.set(k, v), removeItem: (k: string) => void box.delete(k) };
const { clean, debugging, forget, note, recorded, setDebug } = await import("../src/record");
const said = clean('PUT https://cad.example.com/api/x Bearer abcDEF123._-x 192.168.1.20:3000 me@example.com Basic YWRhbTpwYXNz Couldn\'t open "Dad\'s shed.stl" on “Gate latch” ' + "k".repeat(43));
for (const w of ["cad.example", "abcDEF", "192.168", "me@", "YWRh", "shed", "Gate", "kkkk"]) check(`the record never has: ${w}`, !said.includes(w), said);
check("…and still says what happened", /^PUT \(server\)\/api\/x/.test(said) && /Couldn't open/.test(said), said);
forget(); note("kernel", "evaluate", 12.4, true); check("a detail isn't kept without debug mode", !recorded().length);
note("kernel", "evaluate failed: no", 12.4); check("what goes wrong is", /Z kernel evaluate failed: no 12 ms$/.test(recorded()[0] ?? ""), recorded()[0]);
for (let k = 0; k < 3000; k++) note("app", "line " + k); check("it can't grow without end", recorded().length <= 480 && recorded().at(-1)!.endsWith("line 2999"), String(recorded().length));
setDebug(true); note("kernel", "evaluate", 3, true); check("in debug mode the details are kept", debugging() && recorded().at(-1)!.endsWith("evaluate 3 ms"));
box.set("dadcad-debug", "1"); setDebug(false); check("and it can be switched off", !debugging()); forget();
