// The server's project store: several devices saving one part (a save carries the version it was made from; one made
// from an older version than the server's is refused as a clash, never written over the other device's work), the
// light version check a device makes coming back from the background, the parts list, and the small things around
// it (a password with colons in it, a bad address). Runs the real server on a spare port with its own data folder.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const g = globalThis as any;
g.__dadcadTests ??= { pass: 0, fail: 0, failures: [] as string[] };
const T = g.__dadcadTests;
function check(name: string, ok: boolean, detail = "") {
  if (ok) { T.pass++; console.log(`  ok   ${name}`); }
  else { T.fail++; T.failures.push(name); console.log(`  FAIL ${name}${detail ? " — " + detail : ""}`); }
}

const root = fileURLToPath(new URL("..", import.meta.url));
async function serve(env: Record<string, string> = {}) {
  const data = mkdtempSync(join(tmpdir(), "dadcad-srv-"));
  const port = 3900 + Math.floor(Math.random() * 600);
  const p = spawn(process.execPath, [join(root, "server/server.mjs")], { env: { ...process.env, PORT: String(port), DATA_DIR: data, BASIC_AUTH_USER: "", BASIC_AUTH_PASS: "", ...env }, stdio: "ignore" });
  const base = `http://127.0.0.1:${port}`;
  for (let k = 0; k < 100; k++) { try { await fetch(`${base}/api/health`, { headers: authHeader(env) }); break; } catch { await new Promise((r) => setTimeout(r, 50)); } }
  return { base, stop: () => { p.kill(); try { rmSync(data, { recursive: true, force: true }); } catch { /* */ } } };
}
function authHeader(env: Record<string, string>): Record<string, string> {
  return env.BASIC_AUTH_USER ? { Authorization: "Basic " + Buffer.from(`${env.BASIC_AUTH_USER}:${env.BASIC_AUTH_PASS}`).toString("base64") } : {};
}
const doc = (modified: number, name = "Bracket") => JSON.stringify({ format: "dadcad", id: "p1", name, modified, features: [], thumbnail: "data:image/webp;base64,AA" });

{
  const s = await serve();
  const put = (body: string, h: Record<string, string> = {}) => fetch(`${s.base}/api/projects/p1`, { method: "PUT", headers: { "Content-Type": "application/json", ...h }, body });
  try {
    check("server: a new part is saved", (await put(doc(1000))).status === 200);
    check("server: the next save, made from the version it has, goes in", (await put(doc(2000), { "X-DadCAD-Base": "1000" })).status === 200);
    const clash = await put(doc(3000, "Other device"), { "X-DadCAD-Base": "1000" });
    const cj = await clash.json();
    check("server: a save made from an older version is refused as a clash, not written over the newer one", clash.status === 409 && cj.conflict === true && cj.modified === 2000, JSON.stringify(cj));
    check("server: …and the newer version is still there", (await (await fetch(`${s.base}/api/projects/p1`)).json()).modified === 2000);
    check("server: the same save sent again isn't a clash", (await put(doc(2000), { "X-DadCAD-Base": "1000" })).status === 200);
    check("server: a device whose clock is behind still saves over the version it was made from", (await put(doc(1500), { "X-DadCAD-Base": "2000" })).status === 200);
    const old = await put(doc(100));
    check("server: without a version (an older app), an older copy never overwrites a newer one", old.status === 409 && !(await old.json()).conflict);
    check("server: keeping this copy on purpose goes in", (await put(doc(5000, "Kept"), { "X-DadCAD-Base": "1", "X-DadCAD-Force": "1" })).status === 200);
    const meta = await (await fetch(`${s.base}/api/projects/p1?meta=1`)).json();
    check("server: the version check is just the version", meta.modified === 5000 && meta.name === "Kept" && !("features" in meta), JSON.stringify(meta));
    await put(doc(6000, "Renamed"), { "X-DadCAD-Base": "5000" });
    const list = await (await fetch(`${s.base}/api/projects`)).json();
    check("server: the parts list has the latest name, version and picture", list.length === 1 && list[0].name === "Renamed" && list[0].modified === 6000 && list[0].thumbnail?.startsWith("data:image"), JSON.stringify(list));
    check("server: a bad address is a 400, not a server error", (await fetch(`${s.base}/%E0%A4%A`)).status === 400);
    // two devices saving at the same moment, both from the same version: one goes in, the other is told
    const [a, b] = await Promise.all([put(doc(7000, "Phone"), { "X-DadCAD-Base": "6000" }), put(doc(7001, "Desk"), { "X-DadCAD-Base": "6000" })]);
    check("server: two saves at once from the same version — one goes in, the other is a clash", [a.status, b.status].sort().join() === "200,409", `${a.status}, ${b.status}`);
    await fetch(`${s.base}/api/projects/p1`, { method: "DELETE" });
    check("server: a deleted part leaves the list", (await (await fetch(`${s.base}/api/projects`)).json()).length === 0);
  } finally { s.stop(); }
}
{
  const env = { BASIC_AUTH_USER: "adam", BASIC_AUTH_PASS: "pa:ss:word" };
  const s = await serve(env);
  try {
    const as = (u: string, p: string) => fetch(`${s.base}/api/projects`, { headers: { Authorization: "Basic " + Buffer.from(`${u}:${p}`).toString("base64") } }).then((r) => r.status);
    check("server: a password with colons in it lets you in", (await as("adam", "pa:ss:word")) === 200);
    check("server: …and only that password", (await as("adam", "pa")) === 401 && (await as("adam", "wrong")) === 401 && (await as("bob", "pa:ss:word")) === 401);
    check("server: no password, no parts", (await fetch(`${s.base}/api/projects`)).status === 401);
  } finally { s.stop(); }
}

{
  // phones and tablets: each connects with the password once and gets a token of its own
  const env = { BASIC_AUTH_USER: "adam", BASIC_AUTH_PASS: "p:w" }, s = await serve(env), pw = authHeader(env);
  const post = (h: Record<string, string>, body = JSON.stringify({ name: "Phone" })) => fetch(`${s.base}/api/devices`, { method: "POST", headers: { "X-DadCAD-App": "1", ...h }, body });
  try {
    check("server: only an app is connected, not whatever page asks", (await fetch(`${s.base}/api/devices`, { method: "POST", headers: pw, body: "{}" })).status === 400);
    const none = await post({}); check("server: connecting without the password says one is needed", none.status === 401 && (await none.json()).password === true);
    check("server: …and the wrong one is refused", (await post({ Authorization: "Basic " + Buffer.from("adam:nope").toString("base64") })).status === 401);
    const a = await (await post(pw)).json(), b = await (await post(pw, JSON.stringify({ name: "Tab\nlet" }))).json(), as = (t: string) => ({ Authorization: `Bearer ${t}` });
    check("server: the right one gives a token", typeof a.token === "string" && a.token.length > 40 && a.token !== b.token);
    check("server: with it the parts can be read and saved", (await fetch(`${s.base}/api/projects/p1`, { method: "PUT", headers: as(a.token), body: doc(1) })).status === 200 && (await fetch(`${s.base}/api/projects`, { headers: as(a.token) })).status === 200);
    const list = await (await fetch(`${s.base}/api/devices`, { headers: as(a.token) })).json();
    check("server: what's connected, by name, never its token", list.length === 2 && list.some((d: any) => d.name === "Tab let") && list.find((d: any) => d.name === "Phone").me === true && !JSON.stringify(list).includes(a.token) && !JSON.stringify(list).includes("hash"), JSON.stringify(list));
    check("server: a phone signed out from the web is out at once", (await fetch(`${s.base}/api/devices/${a.id}`, { method: "DELETE", headers: pw })).status === 200 && (await fetch(`${s.base}/api/projects`, { headers: as(a.token) })).status === 401);
    check("server: …the other isn't, and can sign itself out", (await fetch(`${s.base}/api/projects`, { headers: as(b.token) })).status === 200 && (await fetch(`${s.base}/api/devices/me`, { method: "DELETE", headers: as(b.token) })).status === 200 && (await fetch(`${s.base}/api/projects`, { headers: as(b.token) })).status === 401);
    check("server: no made-up name gets at anything", (await fetch(`${s.base}/api/devices/constructor`, { method: "DELETE", headers: pw })).status === 404);
    for (let k = 0; k < 12; k++) await post({ Authorization: "Basic " + Buffer.from(`adam:${k}`).toString("base64") });
    check("server: ten wrong passwords and it waits", (await post(pw)).status === 429);
  } finally { s.stop(); }
}
